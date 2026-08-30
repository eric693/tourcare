// 啟動。單獨一個檔案而不是 index.html 裡的 inline script：
// 安全標頭的 script-src 只允許 'self'，inline script 會被 CSP 擋掉。
App.boot();
