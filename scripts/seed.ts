// @ts-nocheck
import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { connectDB } from "../src/config/db.js";
import User from "../src/models/User.js";
import Store from "../src/models/Store.js";
import Product from "../src/models/Product.js";

const seedProducts=[
 ["Sweet red apples","Fruits","kg",280,245,44,"https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?w=800&q=85","Crisp, juicy apples with a naturally sweet bite."],
 ["Fresh local bananas","Fruits","dozen",110,null,65,"https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?w=800&q=85","Everyday ripe bananas, perfect for breakfast and snacks."],
 ["Garden spinach","Vegetables","bunch",35,null,34,"https://images.unsplash.com/photo-1576045057995-568f588f82fb?w=800&q=85","Fresh leafy greens, selected for everyday cooking."],
 ["Farm carrots","Vegetables","kg",90,80,28,"https://images.unsplash.com/photo-1445282768818-728615cc910a?w=800&q=85","Sweet and colourful carrots for salads, soups and sides."],
 ["Whole milk","Dairy","litre",95,null,38,"https://images.unsplash.com/photo-1563636619-e9143da7973b?w=800&q=85","Fresh, creamy milk for tea, coffee and everyday meals."],
 ["Free-range eggs","Dairy","dozen",165,150,22,"https://images.unsplash.com/photo-1506976785307-8732e854ad03?w=800&q=85","A kitchen essential, packed carefully for delivery."],
 ["Sourdough loaf","Bakery","loaf",180,160,12,"https://images.unsplash.com/photo-1585478259715-876acc5be8eb?w=800&q=85","A soft-centred loaf with a beautifully crisp crust."],
 ["Premium basmati rice","Pantry","kg",145,null,80,"https://images.unsplash.com/photo-1586201375761-83865001e31c?w=800&q=85","Long-grain aromatic rice for a special everyday meal."],
 ["Red tomatoes","Vegetables","kg",75,null,46,"https://images.unsplash.com/photo-1546094096-0df4bcaaa337?w=800&q=85","Bright, ripe tomatoes for cooking and salads."],
 ["Green bell peppers","Vegetables","kg",190,170,7,"https://images.unsplash.com/photo-1563565375-f3fdfdbefa83?w=800&q=85","Crunchy peppers with a fresh, mild flavour."],
 ["Chicken breast","Meat & Fish","kg",390,365,18,"https://images.unsplash.com/photo-1604503468506-a8da13d82791?w=800&q=85","Lean chicken breast, ideal for quick weekday meals."],
 ["Fresh lemons","Fruits","piece",12,null,120,"https://images.unsplash.com/photo-1513558161293-cdaf765edfd47?w=800&q=85","Zesty lemons for drinks, dressings and cooking."],
 ["Natural yoghurt","Dairy","500g tub",130,null,16,"https://images.unsplash.com/photo-1488477181946-6428a0291777?w=800&q=85","Thick and creamy yoghurt for breakfast or a snack."],
 ["Red lentils","Pantry","kg",125,115,31,"https://images.unsplash.com/photo-1515543904379-3d757afe72e4?w=800&q=85","A pantry staple for comforting soups and dals."],
 ["Fresh coriander","Vegetables","bunch",20,null,3,"https://images.unsplash.com/photo-1615485500704-8e990f9900f2?w=800&q=85","Fragrant coriander to finish your favourite dishes."]
];
try{
 await connectDB();
 const adminEmail=(process.env.ADMIN_EMAIL||"admin@greenbasket.local").toLowerCase();
 const adminPassword=process.env.ADMIN_PASSWORD;
 let admin=await User.findOne({email:adminEmail});
 if(!admin&&adminPassword){admin=await User.create({name:"GreenBasket Admin",email:adminEmail,passwordHash:await bcrypt.hash(adminPassword,12),role:"admin"});console.log(`Created admin account: ${adminEmail}`)}
 else if(!admin&&!adminPassword)console.log("ADMIN_EMAIL/ADMIN_PASSWORD not set; skipped admin creation.");
 const managerEmail="demo.manager@greenbasket.local";
 let manager=await User.findOne({email:managerEmail});
 if(!manager){
  const generatedPassword=process.env.DEMO_MANAGER_PASSWORD||crypto.randomBytes(18).toString("base64url");
  manager=await User.create({name:"GreenBasket Demo Manager",email:managerEmail,passwordHash:await bcrypt.hash(generatedPassword,12),role:"manager",isActive:true,managerVerificationStatus:"approved",managerVerifiedAt:new Date()});
  const store=await Store.create({name:"Green Valley Grocery",slug:"green-valley-grocery",address:"Kushtia, Bangladesh",manager:manager._id,isActive:true});
  manager.store=store._id;await manager.save();
  console.log(`Created demo manager ${managerEmail} / ${generatedPassword}`);
 }
 let store=await Store.findById(manager.store);if(!store){store=await Store.create({name:"Green Valley Grocery",slug:"green-valley-grocery",manager:manager._id,isActive:true});manager.store=store._id;await manager.save()}
 if(manager.managerVerificationStatus !== "approved"){manager.managerVerificationStatus="approved";manager.isActive=true;manager.managerVerifiedAt=manager.managerVerifiedAt||new Date();await manager.save()}
 if(!store.isActive){store.isActive=true;await store.save()}
 let created=0;
 for(const [name,category,unit,price,discountPrice,stock,image,description] of seedProducts){const exists=await Product.findOne({name,store:store._id});if(!exists){await Product.create({name,slug:name.toLowerCase().replace(/[^a-z0-9]+/g,"-"),category,unit,price,discountPrice,stock,image,description,store:store._id,createdBy:manager._id});created++}}
 console.log(`Seed complete. Added ${created} sample products to ${store.name}.`);
}catch(error){console.error(error);process.exitCode=1}finally{await mongoose.disconnect()}
