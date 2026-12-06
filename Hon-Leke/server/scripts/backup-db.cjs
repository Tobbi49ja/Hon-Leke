require('dns').setServers(['8.8.8.8','1.1.1.1']);
const fs = require('fs');
const path = require('path');
try { require('dotenv').config(); } catch (e) {}
const mongoose = require('mongoose');

const uri = process.env.MONGODB_URI || process.env.MONGO_URI || process.env.DATABASE_URL;
if (!uri) { console.error('No Mongo URI found in .env (checked MONGODB_URI, MONGO_URI, DATABASE_URL)'); process.exit(1); }

(async () => {
  await mongoose.connect(uri);
  const out = path.join(__dirname, '..', '..', 'backup-before-slugs');
  fs.mkdirSync(out, { recursive: true });
  const cols = await mongoose.connection.db.listCollections().toArray();
  for (const { name } of cols) {
    if (name.startsWith('system.')) continue;
    const docs = await mongoose.connection.db.collection(name).find({}).toArray();
    fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(docs, null, 2));
    console.log(name + ': ' + docs.length + ' docs');
  }
  await mongoose.disconnect();
  console.log('Backup saved to ' + out);
})().catch(e => { console.error(e.message); process.exit(1); });

