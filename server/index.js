import app from './src/app.js';
import { env } from './src/config/env.js';
app.listen(env.port, '127.0.0.1',()=>console.log(`Floo API http://127.0.0.1:${env.port}`));
