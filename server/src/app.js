import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import authRoutes from './routes/authRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const app=express();
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use(cors({
  origin(origin, callback) {
    if (!origin || env.clientOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin tidak diizinkan'));
  },
  credentials:true
}));
app.use(express.json({limit:'32kb'}));
app.use(cookieParser());
const publicDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/public');
app.get(['/privacy.html', '/terms.html', '/legal.css'], (req, res) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  res.sendFile(req.path.slice(1), { root: publicDirectory });
});
app.get('/health', (req,res)=>res.json({ok:true}));
app.use('/api',authRoutes);
app.use('/api',orderRoutes);
app.use(notFound);
app.use(errorHandler);
export default app;
