# ক্যাশ, মাল্টি-ব্যাংক ও পার্টি লেজার প্রজেক্ট

## এই ফোল্ডারের ফাইলসমূহ
- `index.html` — সম্পূর্ণ ফ্রন্টএন্ড অ্যাপ্লিকেশন (ক্লিন থিম + লিকুইড গ্লাস থিম + মাল্টি-বিজনেস + মাল্টি-ইউজার)
- `wrangler.jsonc` — Cloudflare Deploy কনফিগারেশন ফাইল
- `schema.sql` — Cloudflare D1 ডাটাবেজ টেবিল স্কিমা
- `worker.js` — Cloudflare Worker ব্যাকএন্ড API

## GitHub ও Cloudflare-এ আপলোড করার নিয়ম
1. এই ZIP ফাইলটি আনজিপ (Extract) করুন।
2. ভেতরের ৫টি ফাইল সরাসরি আপনার GitHub রিপোজিটরিতে আপলোড করুন।
3. Cloudflare Pages বা Workers থেকে GitHub রিপোজিটরি সিলেক্ট করে Deploy করুন (অথবা Direct Upload-এ আনজিপ করা ফোল্ডারটি দিন)।