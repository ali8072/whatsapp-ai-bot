# ربات هوشمند واتساپ (دوست و همراه)

این پروژه در مسیر `~/Documents/whatsapp-ai-bot` ساخته شده و به صورت خودکار با پنل وب روی پورت `3000` اجرا می‌شود.

## کارهایی که انجام شده و آماده است
- اتصال مستقیم به واتساپ وب با `@whiskeysockets/baileys` (بدون نیاز به مرورگر سنگین)
- پنل مدیریت وب فارسی در آدرس `http://localhost:3000`
- روتر چندگانه API رایگان با سوئیچ خودکار در صورت پر شدن سهمیه (Gemini, Groq, OpenRouter, Mistral, Cerebras, Custom/Ollama)
- حافظه مکالمه مجزا برای هر مخاطب (`data/store.json`)
- امکان تعیین سطح رابطه برای هر مخاطب به صورت جداگانه: **دوستانه**، **صمیمی**، **دوست‌دختر (رمانتیک)**
- فیلتر امنیتی `whitelist` (تا زمانی که خودتان مخاطب را در پنل تایید نکنید، ربات به کسی پیام نمی‌دهد)

## فقط ۲ کار مهم که باید توسط شما انجام شود
1. **گرفتن حداقل یک API Key رایگان** (ثبت‌نام نیاز به ایمیل/حساب شخصی شما دارد):
   - **Google Gemini** (پیشنهاد اول): https://aistudio.google.com/apikey
   - **Groq** (بسیار سریع): https://console.groq.com/keys
   - **OpenRouter** (مدل‌های `:free` خودکار): https://openrouter.ai/keys
   - **Mistral AI**: https://console.mistral.ai/api-keys
   - **Cerebras**: https://cloud.cerebras.ai/
   - کلید را در پنل وب (`http://localhost:3000`) بخش ۲ وارد و ذخیره کنید و دکمه «تست هوش مصنوعی» را بزنید.
2. **اسکن QR کد واتساپ**:
   - در همان پنل وب (`http://localhost:3000`) بخش ۱، QR کد نمایش داده می‌شود.
   - در گوشی وارد **WhatsApp > Linked Devices > Link a Device** شوید و کد را اسکن کنید.

## اجرای دستی سرور (در صورت نیاز)
```bash
cd ~/Documents/whatsapp-ai-bot
npm start
```
