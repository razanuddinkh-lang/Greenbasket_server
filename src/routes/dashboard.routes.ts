// @ts-nocheck
import { Router } from "express";
import mongoose from "mongoose";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import User from "../models/User.js";
import Store from "../models/Store.js";
import Payment from "../models/Payment.js";
import { requireAuth } from "../middleware/auth.js";
const router=Router();
const monthLabel={"01":"Jan","02":"Feb","03":"Mar","04":"Apr","05":"May","06":"Jun","07":"Jul","08":"Aug","09":"Sep","10":"Oct","11":"Nov","12":"Dec"};
async function salesPipeline(match){return Order.aggregate([{ $match:{...match,paymentStatus:"Paid"}},{ $group:{_id:{$dateToString:{format:"%Y-%m",date:"$createdAt"}},revenue:{$sum:"$totalAmount"}}},{ $sort:{_id:1}},{ $project:{_id:0,month:"$_id",revenue:1}}]);}
router.get("/overview",requireAuth,async(req,res,next)=>{
 try{
  const role=req.user.role; let overview={};
  if(role==="admin"){
   const [totalCustomers,totalManagers,pendingManagerApprovals,totalStores,totalProducts,totalOrders,pendingOrders,deliveredOrders,revenue,recentOrders,salesByMonth,orderStatus]=await Promise.all([
    User.countDocuments({role:"customer"}),User.countDocuments({role:"manager"}),User.countDocuments({role:"manager",managerVerificationStatus:"pending"}),Store.countDocuments({isActive:true}),Product.countDocuments({isActive:true}),Order.countDocuments(),Order.countDocuments({status:{$in:["Pending","Pending Payment","Confirmed","Processing","Ready for Delivery","Out for Delivery"]}}),Order.countDocuments({status:"Delivered"}),Payment.aggregate([{$match:{status:"Paid"}},{$group:{_id:null,total:{$sum:"$amount"}}}]),Order.find().populate("customer","name").populate("store","name").sort({createdAt:-1}).limit(6),salesPipeline({}),Order.aggregate([{$group:{_id:"$status",value:{$sum:1}}},{$project:{_id:0,name:"$_id",value:1}}])
   ]);
   overview={totalCustomers,totalManagers,pendingManagerApprovals,totalStores,totalProducts,totalOrders,pendingOrders,deliveredOrders,totalRevenue:revenue[0]?.total||0,recentOrders,salesByMonth:salesByMonth.map(x=>({...x,month:monthLabel[x.month.slice(-2)]||x.month})),orderStatus};
  }else if(role==="manager"){
   const storeId=req.user.store?._id||req.user.store;if(!storeId)return res.status(400).json({message:"No store is assigned to this manager account."});
   const [totalProducts,availableProducts,lowStockProducts,outOfStockProducts,totalOrders,pendingOrders,completedOrders,sales,recentOrders,salesByMonth,orderStatus]=await Promise.all([
    Product.countDocuments({store:storeId,isActive:true}),Product.countDocuments({store:storeId,isActive:true,stock:{$gt:0}}),Product.countDocuments({store:storeId,isActive:true,stock:{$gt:0,$lte:5}}),Product.countDocuments({store:storeId,isActive:true,stock:0}),Order.countDocuments({store:storeId}),Order.countDocuments({store:storeId,status:{$in:["Pending","Pending Payment","Confirmed","Processing","Ready for Delivery","Out for Delivery"]}}),Order.countDocuments({store:storeId,status:"Delivered"}),Order.aggregate([{$match:{store:new mongoose.Types.ObjectId(storeId),paymentStatus:"Paid"}},{$group:{_id:null,total:{$sum:"$totalAmount"}}}]),Order.find({store:storeId}).populate("customer","name").sort({createdAt:-1}).limit(6),salesPipeline({store:new mongoose.Types.ObjectId(storeId)}),Order.aggregate([{$match:{store:new mongoose.Types.ObjectId(storeId)}},{$group:{_id:"$status",value:{$sum:1}}},{$project:{_id:0,name:"$_id",value:1}}])
   ]);
   overview={totalProducts,availableProducts,lowStockProducts,outOfStockProducts,totalOrders,pendingOrders,completedOrders,totalSales:sales[0]?.total||0,recentOrders,salesByMonth:salesByMonth.map(x=>({...x,month:monthLabel[x.month.slice(-2)]||x.month})),orderStatus};
  }else{
   const match={customer:req.user._id};const [totalOrders,pendingOrders,completedOrders,cancelledOrders,recentOrders,orderStatus]=await Promise.all([
    Order.countDocuments(match),Order.countDocuments({...match,status:{$in:["Pending","Pending Payment","Confirmed","Processing","Ready for Delivery","Out for Delivery"]}}),Order.countDocuments({...match,status:"Delivered"}),Order.countDocuments({...match,status:"Cancelled"}),Order.find(match).populate("store","name").sort({createdAt:-1}).limit(6),Order.aggregate([{$match:{customer:req.user._id}},{$group:{_id:"$status",value:{$sum:1}}},{$project:{_id:0,name:"$_id",value:1}}])
   ]);overview={totalOrders,pendingOrders,completedOrders,cancelledOrders,recentOrders,orderStatus};
  }
  res.json({overview});
 }catch(error){next(error)}
});
export default router;
