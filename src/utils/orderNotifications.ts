// @ts-nocheck
import Order from "../models/Order.js";
import "../models/Store.js";
import User from "../models/User.js";
import { escapeHtml, isSmtpConfigured, sendGreenBasketEmail } from "./mailer.js";

const frontendBase = () => (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
const formatMoney = (value) => `৳${Number(value || 0).toFixed(2)}`;
const paymentMethodLabel = (method) => method === "cod" ? "Cash on Delivery" : "Online Payment (SSLCommerz)";
const paymentStatusLabel = (status) => status || "Unpaid";

function orderItemsRows(order) {
  return (order.items || []).map(item => {
    const lineTotal = Number(item.price || 0) * Number(item.quantity || 0);
    return `<tr><td style="padding:8px;border-bottom:1px solid #eef2ec">${escapeHtml(item.name)}</td><td style="padding:8px;border-bottom:1px solid #eef2ec">${escapeHtml(String(item.quantity))} × ${escapeHtml(item.unit || "piece")}</td><td style="padding:8px;border-bottom:1px solid #eef2ec">${formatMoney(item.price)}</td><td style="padding:8px;border-bottom:1px solid #eef2ec;text-align:right">${formatMoney(lineTotal)}</td></tr>`;
  }).join("");
}

function orderItemsText(order) {
  return (order.items || []).map(item =>
    `- ${item.name}: ${item.quantity} × ${item.unit || "piece"} @ ${formatMoney(item.price)} = ${formatMoney(Number(item.price || 0) * Number(item.quantity || 0))}`
  ).join("\n");
}

function addressText(order) {
  const address = order.deliveryAddress || {};
  return [address.name, address.phone, address.address].filter(Boolean).join(", ") || "Not provided";
}

function wrapEmail(title, intro, bodyHtml) {
  return `<div style="font-family:Arial,sans-serif;background:#f7f8f2;padding:24px;color:#2f4635"><div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e7ece4;border-radius:12px;overflow:hidden"><div style="background:#28563a;color:#ffffff;padding:20px 24px"><h2 style="margin:0;font-size:20px">${escapeHtml(title)}</h2></div><div style="padding:22px 24px"><p style="margin:0 0 14px;line-height:1.6">${intro}</p>${bodyHtml}</div></div><p style="max-width:620px;margin:14px auto 0;color:#7b897e;font-size:12px;text-align:center">GreenBasket · Fresh groceries delivered with care</p></div>`;
}

function orderSummaryHtml(order, showCustomer = false) {
  const storeName = typeof order.store === "object" ? order.store?.name : "";
  const rows = orderItemsRows(order);
  return `
    <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13px">
      <tr><td style="padding:6px 0;color:#76857a">Order number</td><td style="padding:6px 0;text-align:right"><b>${escapeHtml(order.orderNumber)}</b></td></tr>
      <tr><td style="padding:6px 0;color:#76857a">Store</td><td style="padding:6px 0;text-align:right">${escapeHtml(storeName || "GreenBasket store")}</td></tr>
      <tr><td style="padding:6px 0;color:#76857a">Order status</td><td style="padding:6px 0;text-align:right"><b>${escapeHtml(order.status || "Pending")}</b></td></tr>
      <tr><td style="padding:6px 0;color:#76857a">Payment</td><td style="padding:6px 0;text-align:right">${escapeHtml(paymentMethodLabel(order.paymentMethod))} · ${escapeHtml(paymentStatusLabel(order.paymentStatus))}</td></tr>
    </table>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin:12px 0">
      <thead><tr style="background:#f3f7f1"><th style="padding:8px;text-align:left">Item</th><th style="padding:8px;text-align:left">Quantity</th><th style="padding:8px;text-align:left">Price</th><th style="padding:8px;text-align:right">Total</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin:12px 0">
      <tr><td style="padding:4px 0;color:#76857a">Subtotal</td><td style="padding:4px 0;text-align:right">${formatMoney(order.subtotal)}</td></tr>
      <tr><td style="padding:4px 0;color:#76857a">Delivery charge</td><td style="padding:4px 0;text-align:right">${formatMoney(order.deliveryCharge)}</td></tr>
      <tr><td style="padding:8px 0;border-top:1px solid #e7ece4"><b>Total</b></td><td style="padding:8px 0;border-top:1px solid #e7ece4;text-align:right"><b>${formatMoney(order.totalAmount)}</b></td></tr>
    </table>
    <p style="font-size:13px;line-height:1.6;margin:12px 0 0"><b>Delivery address:</b> ${escapeHtml(addressText(order))}</p>
    ${showCustomer && order.customer?.email ? `<p style="font-size:13px;line-height:1.6;margin:8px 0 0"><b>Customer:</b> ${escapeHtml(order.customer.name || "Customer")} (${escapeHtml(order.customer.email)})</p>` : ""}
  `;
}

async function safeSend(context, message) {
  if (!isSmtpConfigured()) {
    console.warn(`[GreenBasket] Email skipped (${context}): SMTP is not configured.`);
    return;
  }
  try {
    await sendGreenBasketEmail(message);
  } catch (error) {
    console.error(`[GreenBasket] Email failed (${context}):`, error?.message || error);
  }
}

async function loadOrderRecipients(orderIds) {
  const ids = (orderIds || []).filter(Boolean);
  if (!ids.length) return [];
  const orders = await Order.find({ _id: { $in: ids } })
    .populate("customer", "name email")
    .populate("store", "name manager");
  const managerIds = [...new Set(orders.map(order => order.store?.manager).filter(Boolean).map(String))];
  const managers = managerIds.length
    ? await User.find({ _id: { $in: managerIds } }).select("name email").lean()
    : [];
  const managerMap = new Map(managers.map(manager => [String(manager._id), manager]));
  return orders.map(order => ({
    order,
    customer: order.customer && order.customer.email ? order.customer : null,
    manager: order.store?.manager ? managerMap.get(String(order.store.manager)) : null
  }));
}

function customerConfirmationEmail(order, { paymentReceived = false } = {}) {
  const storeName = typeof order.store === "object" ? order.store?.name : "GreenBasket store";
  const title = paymentReceived ? `Payment received for order ${order.orderNumber}` : `Order ${order.orderNumber} placed`;
  const intro = paymentReceived
    ? "Thank you for your purchase! Your payment was received successfully and your order is now being prepared."
    : "Thank you for your order! We have received it and it will be prepared for delivery. You can pay cash when your order arrives.";
  const link = `${frontendBase()}/dashboard?tab=orders`;
  const html = wrapEmail(title, intro, `${orderSummaryHtml(order)}<p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;background:#28563a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:bold">View your orders</a></p>`);
  const text = `Hello ${order.customer?.name || "customer"},\n\n${intro}\n\nOrder: ${order.orderNumber}\nStore: ${storeName}\nStatus: ${order.status}\nPayment: ${paymentMethodLabel(order.paymentMethod)} (${paymentStatusLabel(order.paymentStatus)})\n\nItems:\n${orderItemsText(order)}\n\nSubtotal: ${formatMoney(order.subtotal)}\nDelivery: ${formatMoney(order.deliveryCharge)}\nTotal: ${formatMoney(order.totalAmount)}\n\nDelivery address: ${addressText(order)}\n\nView your orders: ${link}\n\nThank you for shopping with GreenBasket.`;
  return { to: order.customer.email, subject: `${title} - GreenBasket`, text, html };
}

function managerSaleEmail(order) {
  const customer = order.customer;
  const title = `New sale received: Order ${order.orderNumber}`;
  const intro = `You have received a new order worth <b>${formatMoney(order.totalAmount)}</b>. Please review it in your manager dashboard and prepare it for the customer.`;
  const link = `${frontendBase()}/dashboard?tab=orders`;
  const html = wrapEmail(title, intro, `${orderSummaryHtml(order, true)}<p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;background:#28563a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:bold">Open manager orders</a></p>`);
  const text = `Hello ${order.store?.managerName || "Store Manager"},\n\nYou received a new order worth ${formatMoney(order.totalAmount)}.\n\nOrder: ${order.orderNumber}\nCustomer: ${customer?.name || "Customer"} (${customer?.email || "email unavailable"})\nPhone: ${order.deliveryAddress?.phone || "not provided"}\nStatus: ${order.status}\nPayment: ${paymentMethodLabel(order.paymentMethod)} (${paymentStatusLabel(order.paymentStatus)})\n\nItems:\n${orderItemsText(order)}\n\nSubtotal: ${formatMoney(order.subtotal)}\nDelivery: ${formatMoney(order.deliveryCharge)}\nTotal: ${formatMoney(order.totalAmount)}\n\nDelivery address: ${addressText(order)}\n\nOpen manager orders: ${link}`;
  return { to: order.store?.managerEmail, subject: `${title} - ${formatMoney(order.totalAmount)}`, text, html };
}

export async function notifyOrderPlaced(orderIds, options = {}) {
  try {
    const entries = await loadOrderRecipients(orderIds);
    const tasks = [];
    for (const { order, customer, manager } of entries) {
      if (customer?.email) {
        const message = customerConfirmationEmail({ ...order.toObject(), customer: customer.toObject ? customer.toObject() : customer }, options);
        tasks.push(safeSend(`customer confirmation ${order.orderNumber}`, message));
      }
      if (manager?.email) {
        const orderForManager = {
          ...order.toObject(),
          customer: order.customer,
          store: { ...(order.store?.toObject ? order.store.toObject() : order.store), managerName: manager.name, managerEmail: manager.email }
        };
        const message = managerSaleEmail(orderForManager);
        tasks.push(safeSend(`manager new sale ${order.orderNumber}`, message));
      }
    }
    await Promise.allSettled(tasks);
  } catch (error) {
    console.error("[GreenBasket] Order placed notifications failed:", error?.message || error);
  }
}

export async function notifyOrderStatusChanged(orderId, previousStatus) {
  try {
    const [entry] = await loadOrderRecipients([orderId]);
    if (!entry?.customer?.email) return;
    const { order, customer } = entry;
    const title = `Order ${order.orderNumber} is now ${order.status}`;
    const intro = previousStatus && previousStatus !== order.status
      ? `Your order status changed from <b>${escapeHtml(previousStatus)}</b> to <b>${escapeHtml(order.status)}</b>.`
      : `Your order status is now <b>${escapeHtml(order.status)}</b>.`;
    const note = order.status === "Delivered"
      ? "Your order has been delivered. Thank you for shopping with GreenBasket!"
      : order.status === "Cancelled"
        ? "Your order has been cancelled. If you need help, please contact GreenBasket support."
        : "You can follow your order progress from your GreenBasket account.";
    const link = `${frontendBase()}/dashboard?tab=orders`;
    const html = wrapEmail(title, intro, `${orderSummaryHtml(order)}<p style="font-size:13px;line-height:1.6;margin:12px 0 0">${escapeHtml(note)}</p><p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;background:#28563a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:bold">Track order</a></p>`);
    const text = `Hello ${customer.name || "customer"},\n\n${intro.replace(/<[^>]+>/g, "")}\n\nOrder: ${order.orderNumber}\nStatus: ${order.status}\nPayment: ${paymentMethodLabel(order.paymentMethod)} (${paymentStatusLabel(order.paymentStatus)})\nTotal: ${formatMoney(order.totalAmount)}\n\n${note}\n\nTrack your order: ${link}`;
    await safeSend(`customer status ${order.orderNumber}`, {
      to: customer.email,
      subject: `${title} - GreenBasket`,
      text,
      html
    });
  } catch (error) {
    console.error("[GreenBasket] Order status notification failed:", error?.message || error);
  }
}

export async function notifyOrderCancelledByCustomer(orderId) {
  try {
    const [entry] = await loadOrderRecipients([orderId]);
    if (!entry) return;
    const { order, customer, manager } = entry;
    const tasks = [];
    if (customer?.email) {
      const link = `${frontendBase()}/dashboard?tab=orders`;
      const html = wrapEmail(`Order ${order.orderNumber} cancelled`, "Your order has been cancelled as requested.", `${orderSummaryHtml(order)}<p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;background:#28563a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:bold">View your orders</a></p>`);
      const text = `Hello ${customer.name || "customer"},\n\nYour order ${order.orderNumber} has been cancelled as requested.\n\nTotal: ${formatMoney(order.totalAmount)}\n\nView your orders: ${link}`;
      tasks.push(safeSend(`customer cancellation ${order.orderNumber}`, {
        to: customer.email,
        subject: `Order ${order.orderNumber} cancelled - GreenBasket`,
        text,
        html
      }));
    }
    if (manager?.email) {
      const link = `${frontendBase()}/dashboard?tab=orders`;
      const html = wrapEmail(`Order ${order.orderNumber} cancelled by customer`, "The customer cancelled this order. No action is needed from you for this order.", `${orderSummaryHtml(order, true)}<p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;background:#28563a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:bold">Open manager orders</a></p>`);
      const text = `Hello ${manager.name || "Store Manager"},\n\nOrder ${order.orderNumber} was cancelled by ${order.customer?.name || "the customer"} (${order.customer?.email || "email unavailable"}).\n\nTotal: ${formatMoney(order.totalAmount)}\n\nOpen manager orders: ${link}`;
      tasks.push(safeSend(`manager cancellation ${order.orderNumber}`, {
        to: manager.email,
        subject: `Order ${order.orderNumber} cancelled by customer - GreenBasket`,
        text,
        html
      }));
    }
    await Promise.allSettled(tasks);
  } catch (error) {
    console.error("[GreenBasket] Customer cancellation notification failed:", error?.message || error);
  }
}

export async function notifyPaymentFailed(orderIds, paymentStatus, transactionId = "") {
  try {
    const entries = await loadOrderRecipients(orderIds);
    const tasks = [];
    for (const { order, customer } of entries) {
      if (!customer?.email) continue;
      const cancelled = paymentStatus === "Cancelled";
      const title = cancelled ? `Payment cancelled for order ${order.orderNumber}` : `Payment failed for order ${order.orderNumber}`;
      const intro = cancelled
        ? "Your online payment was cancelled, so your order was cancelled and no payment was taken."
        : "We could not complete your online payment, so your order was cancelled and no payment was taken.";
      const link = `${frontendBase()}/cart`;
      const html = wrapEmail(title, intro, `${transactionId ? `<p style="font-size:13px;line-height:1.6"><b>Transaction:</b> ${escapeHtml(transactionId)}</p>` : ""}${orderSummaryHtml(order)}<p style="font-size:13px;line-height:1.6;margin:12px 0 0">You can return to your basket and try again whenever you are ready.</p><p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;background:#28563a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:bold">Return to basket</a></p>`);
      const text = `Hello ${customer.name || "customer"},\n\n${intro}\n\nOrder: ${order.orderNumber}\nTotal: ${formatMoney(order.totalAmount)}${transactionId ? `\nTransaction: ${transactionId}` : ""}\n\nReturn to your basket: ${link}`;
      tasks.push(safeSend(`payment ${paymentStatus} ${order.orderNumber}`, {
        to: customer.email,
        subject: `${title} - GreenBasket`,
        text,
        html
      }));
    }
    await Promise.allSettled(tasks);
  } catch (error) {
    console.error("[GreenBasket] Payment failure notification failed:", error?.message || error);
  }
}
