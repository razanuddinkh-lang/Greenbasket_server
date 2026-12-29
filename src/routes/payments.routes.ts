// @ts-nocheck
import { Router } from "express";
import Order from "../models/Order.js";
import Payment from "../models/Payment.js";
import Product from "../models/Product.js";
import { querySSLBySessionKey, validateSSL } from "../utils/sslcommerz.js";
import { notifyOrderPlaced, notifyPaymentFailed } from "../utils/orderNotifications.js";

const router = Router();
const frontend = () => (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");

function amountMatches(result, payment) {
  const returnedAmount = Number(result?.amount ?? result?.currency_amount);
  return Number.isFinite(returnedAmount) && Math.abs(returnedAmount - Number(payment.amount)) < 0.02;
}

function currencyMatches(result) {
  return String(result?.currency || result?.currency_type || "").toUpperCase() === "BDT";
}

function transactionMatches(result, payment) {
  return String(result?.tran_id || "") === String(payment.transactionId);
}

function paymentIsValid(result, payment) {
  const status = String(result?.status || "").toUpperCase();
  return ["VALID", "VALIDATED"].includes(status)
    && String(result?.risk_level ?? "0") !== "1"
    && amountMatches(result, payment)
    && currencyMatches(result)
    && transactionMatches(result, payment);
}

function verifiedFailed(result, payment) {
  return String(result?.status || "").toUpperCase() === "FAILED"
    && transactionMatches(result, payment)
    && amountMatches(result, payment)
    && currencyMatches(result);
}

async function completePaidPayment(payment, validation) {
  const updated = await Payment.findOneAndUpdate(
    { _id: payment._id, status: "Unpaid" },
    {
      $set: {
        status: "Paid",
        gatewayTransactionId: String(validation.bank_tran_id || ""),
        rawResponse: { ...validation, verifiedAt: new Date().toISOString() }
      }
    },
    { new: true }
  );
  if (!updated) {
    const current = await Payment.findById(payment._id);
    return Boolean(current && current.status === "Paid");
  }

  const orderFilter = { payment: payment._id, paymentStatus: "Unpaid", status: { $nin: ["Cancelled", "Delivered"] } };
  const ordersToNotify = await Order.find(orderFilter).select("_id").lean();
  await Order.updateMany(orderFilter, { $set: { paymentStatus: "Paid", status: "Pending" } });
  if (ordersToNotify.length) {
    await notifyOrderPlaced(ordersToNotify.map(order => order._id), { paymentReceived: true });
  }
  return true;
}

async function closeVerifiedFailedPayment(payment, status, verifiedResponse) {
  const updatedPayment = await Payment.findOneAndUpdate(
    { _id: payment._id, status: "Unpaid" },
    { $set: { status, rawResponse: { ...verifiedResponse, verifiedAt: new Date().toISOString() } } },
    { new: true }
  );
  if (!updatedPayment) return;

  const orders = await Order.find({ payment: payment._id, paymentStatus: "Unpaid", status: { $ne: "Cancelled" } });
  const cancelledOrderIds = [];
  for (const order of orders) {
    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: "Unpaid", status: { $ne: "Cancelled" } },
      { $set: { status: "Cancelled", paymentStatus: "Failed", stockDeducted: false } },
      { new: true }
    );
    if (updatedOrder) {
      cancelledOrderIds.push(updatedOrder._id);
      if (order.stockDeducted) {
        for (const item of updatedOrder.items) {
          await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } });
        }
      }
    }
  }
  if (cancelledOrderIds.length) {
    await notifyPaymentFailed(cancelledOrderIds, status, payment.transactionId);
  }
}

async function getGatewayResult(payment, callbackBody) {
  if (callbackBody?.val_id) return validateSSL(callbackBody.val_id);
  const sessionKey = payment.rawResponse?.sessionkey;
  if (!sessionKey) return null;
  return querySSLBySessionKey(sessionKey);
}

async function settleCallback(payment, callbackBody, terminalFailureStatus = "Failed") {
  const result = await getGatewayResult(payment, callbackBody);
  if (!result || !transactionMatches(result, payment)) return "pending";
  if (paymentIsValid(result, payment)) {
    return (await completePaidPayment(payment, result)) ? "success" : "pending";
  }
  if (verifiedFailed(result, payment)) {
    await closeVerifiedFailedPayment(payment, terminalFailureStatus, result);
    return terminalFailureStatus === "Cancelled" ? "cancel" : "fail";
  }
  // Never trust the browser's fail/cancel POST by itself. It is only a hint;
  // the gateway query must independently confirm a terminal status.
  return "pending";
}

router.post("/success", async (req, res) => {
  const transactionId = String(req.body?.tran_id || "");
  try {
    const payment = await Payment.findOne({ transactionId, method: "SSLCommerz" });
    if (!payment) return res.redirect(`${frontend()}/payment/result?status=fail`);
    if (payment.status === "Paid") return res.redirect(`${frontend()}/payment/result?status=success`);
    const status = await settleCallback(payment, req.body || {});
    return res.redirect(`${frontend()}/payment/result?status=${status}`);
  } catch (error) {
    console.error("SSLCommerz success callback:", error.message);
    return res.redirect(`${frontend()}/payment/result?status=pending`);
  }
});

router.post("/fail", async (req, res) => {
  const transactionId = String(req.body?.tran_id || "");
  try {
    const payment = await Payment.findOne({ transactionId, method: "SSLCommerz" });
    if (payment?.status === "Paid") return res.redirect(`${frontend()}/payment/result?status=success`);
    if (payment?.status === "Unpaid") {
      const status = await settleCallback(payment, req.body || {});
      return res.redirect(`${frontend()}/payment/result?status=${status === "success" ? "success" : status === "fail" ? "fail" : "pending"}`);
    }
  } catch (error) {
    console.error("SSLCommerz fail callback:", error.message);
  }
  return res.redirect(`${frontend()}/payment/result?status=pending`);
});

router.post("/cancel", async (req, res) => {
  const transactionId = String(req.body?.tran_id || "");
  try {
    const payment = await Payment.findOne({ transactionId, method: "SSLCommerz" });
    if (payment?.status === "Paid") return res.redirect(`${frontend()}/payment/result?status=success`);
    if (payment?.status === "Unpaid") {
      const status = await settleCallback(payment, req.body || {}, "Cancelled");
      return res.redirect(`${frontend()}/payment/result?status=${status === "success" ? "success" : status === "cancel" ? "cancel" : status === "fail" ? "fail" : "pending"}`);
    }
  } catch (error) {
    console.error("SSLCommerz cancel callback:", error.message);
  }
  return res.redirect(`${frontend()}/payment/result?status=pending`);
});

router.post("/ipn", async (req, res) => {
  try {
    const transactionId = String(req.body?.tran_id || "");
    const payment = await Payment.findOne({ transactionId, method: "SSLCommerz" });
    if (!payment || payment.status === "Paid") return res.status(200).send("OK");
    const result = await getGatewayResult(payment, req.body || {});
    if (result && paymentIsValid(result, payment)) await completePaidPayment(payment, result);
    else if (result && verifiedFailed(result, payment)) await closeVerifiedFailedPayment(payment, "Failed", result);
    res.status(200).send("OK");
  } catch (error) {
    console.error("SSLCommerz IPN validation error:", error.message);
    // Acknowledge the delivery; the gateway may retry. Do not change payment state.
    res.status(200).send("Received");
  }
});

export default router;
