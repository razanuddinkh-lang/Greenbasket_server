// @ts-nocheck
import { Router } from "express";
import Store from "../models/Store.js";
const router = Router();
router.get("/", async (_req,res,next)=>{try{const stores=await Store.find({isActive:true}).select("name slug address").sort({name:1});res.json({stores})}catch(e){next(e)}});
export default router;
