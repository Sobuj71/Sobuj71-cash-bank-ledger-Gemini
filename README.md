# ক্যাশ, ব্যাংক ও ডাইনামিক লেজার — মোহাম্মদিয়া ডিজিটাল ও মোহাম্মদিয়া টেলিকম

## ফোল্ডারের ফাইলসমূহ
1. `index.html` — সম্পূর্ণ অ্যাপ্লিকেশন (১৮টি সিঙ্কড থিম, ঝুলন্ত ল্যাম্প লগইন, Cloudflare D1 লাইভ সিঙ্ক, স্টাফ পারমিশন, ট্র্যাশ বিন, প্রিন্টেবল মানি রিসিট, বাংলা ভয়েস এন্ট্রি ও ইনলাইন ক্যালকুলেটর)।
2. `manifest.json` — অ্যান্ড্রয়েড ও ডেস্কটপ হোম স্ক্রিন অ্যাপ ইনস্টল (PWA) কনফিগারেশন।
3. `sw.js` — সম্পূর্ণ অফলাইন ওয়ার্কিং সার্ভিস ওয়ার্কার।
4. `wrangler.jsonc` — Cloudflare Workers ও D1 কনফিগারেশন।
5. `schema.sql` — Cloudflare D1 ডাটাবেজ টেবিল স্কিমা।
6. `worker.js` — Cloudflare Worker API ব্যাকএন্ড।
7. `capacitor.config.json` — সরাসরি Android APK কম্পাইল করার কনফিগারেশন।

## GitHub ও Cloudflare-এ আপলোড এবং ডিপ্লয় নিয়ম
1. ZIP ফাইলটি Extract করুন।
2. আপনার GitHub রিপোজিটরি (`Sobuj7171/Sobuj71-cash-bank-ledger-Gemini`) বা Cloudflare Workers-এ ফাইলগুলো আপলোড করুন।
3. D1 ডাটাবেজ তৈরি করে `schema.sql` রান করুন এবং `wrangler.jsonc`-এ `database_id` বসিয়ে `npx wrangler deploy` চালান।
