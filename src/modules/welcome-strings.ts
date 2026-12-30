// Built-in texts for the welcome page. Machine-checked for completeness by test/welcome.test.ts; have a native speaker read a
// language before relying on it. Any text can be replaced per project with a `welcome_<key>` message in `_locales`.

export type WelcomeKey = "hello" | "thanks" | "pin" | "settings" | "updated";
export type WelcomeStrings = Record<WelcomeKey, string>;

/** `{name}` stands for the extension's name. */
export const WELCOME_STRINGS: Record<string, WelcomeStrings> = {
  en: { hello: "Hello!", thanks: "Thanks for installing {name}", pin: "Pin {name} to your toolbar to find it fast", settings: "Open settings", updated: "{name} was updated" },
  es: { hello: "¡Hola!", thanks: "Gracias por instalar {name}", pin: "Fija {name} en tu barra de herramientas para encontrarlo rápido", settings: "Abrir ajustes", updated: "{name} se ha actualizado" },
  fr: { hello: "Bonjour !", thanks: "Merci d'avoir installé {name}", pin: "Épinglez {name} à votre barre d'outils pour le retrouver vite", settings: "Ouvrir les paramètres", updated: "{name} a été mis à jour" },
  de: { hello: "Hallo!", thanks: "Danke, dass du {name} installiert hast", pin: "Hefte {name} an die Symbolleiste, um es schnell zu finden", settings: "Einstellungen öffnen", updated: "{name} wurde aktualisiert" },
  it: { hello: "Ciao!", thanks: "Grazie per aver installato {name}", pin: "Fissa {name} sulla barra degli strumenti per trovarlo subito", settings: "Apri le impostazioni", updated: "{name} è stato aggiornato" },
  pt: { hello: "Olá!", thanks: "Obrigado por instalar {name}", pin: "Fixe {name} na barra de ferramentas para encontrá-lo rápido", settings: "Abrir configurações", updated: "{name} foi atualizado" },
  nl: { hello: "Hallo!", thanks: "Bedankt voor het installeren van {name}", pin: "Maak {name} vast in je werkbalk om het snel te vinden", settings: "Instellingen openen", updated: "{name} is bijgewerkt" },
  sv: { hello: "Hej!", thanks: "Tack för att du installerade {name}", pin: "Fäst {name} i verktygsfältet så hittar du det snabbt", settings: "Öppna inställningar", updated: "{name} har uppdaterats" },
  da: { hello: "Hej!", thanks: "Tak fordi du installerede {name}", pin: "Fastgør {name} til værktøjslinjen, så du hurtigt finder det", settings: "Åbn indstillinger", updated: "{name} er opdateret" },
  nb: { hello: "Hei!", thanks: "Takk for at du installerte {name}", pin: "Fest {name} i verktøylinjen for å finne det raskt", settings: "Åpne innstillinger", updated: "{name} er oppdatert" },
  fi: { hello: "Hei!", thanks: "Kiitos, kun asensit {name}", pin: "Kiinnitä {name} työkalupalkkiin, niin löydät sen nopeasti", settings: "Avaa asetukset", updated: "{name} on päivitetty" },
  pl: { hello: "Cześć!", thanks: "Dziękujemy za zainstalowanie {name}", pin: "Przypnij {name} do paska narzędzi, aby szybko go znaleźć", settings: "Otwórz ustawienia", updated: "{name} został zaktualizowany" },
  cs: { hello: "Ahoj!", thanks: "Děkujeme, že jste nainstalovali {name}", pin: "Připněte {name} na panel nástrojů, abyste ho rychle našli", settings: "Otevřít nastavení", updated: "{name} byl aktualizován" },
  tr: { hello: "Merhaba!", thanks: "{name} eklentisini yüklediğiniz için teşekkürler", pin: "Hızlı bulmak için {name} eklentisini araç çubuğuna sabitleyin", settings: "Ayarları aç", updated: "{name} güncellendi" },
  ru: { hello: "Привет!", thanks: "Спасибо, что установили {name}", pin: "Закрепите {name} на панели инструментов, чтобы быстро его находить", settings: "Открыть настройки", updated: "{name} обновлено" },
  uk: { hello: "Привіт!", thanks: "Дякуємо, що встановили {name}", pin: "Закріпіть {name} на панелі інструментів, щоб швидко його знаходити", settings: "Відкрити налаштування", updated: "{name} оновлено" },
  el: { hello: "Γεια σας!", thanks: "Ευχαριστούμε που εγκαταστήσατε το {name}", pin: "Καρφιτσώστε το {name} στη γραμμή εργαλείων για να το βρίσκετε γρήγορα", settings: "Άνοιγμα ρυθμίσεων", updated: "Το {name} ενημερώθηκε" },
  ar: { hello: "مرحباً!", thanks: "شكراً لتثبيت {name}", pin: "ثبّت {name} في شريط الأدوات للوصول إليه بسرعة", settings: "فتح الإعدادات", updated: "تم تحديث {name}" },
  he: { hello: "שלום!", thanks: "תודה שהתקנת את {name}", pin: "הצמד את {name} לסרגל הכלים כדי למצוא אותו מהר", settings: "פתח הגדרות", updated: "{name} עודכן" },
  hi: { hello: "नमस्ते!", thanks: "{name} इंस्टॉल करने के लिए धन्यवाद", pin: "{name} को जल्दी खोजने के लिए उसे टूलबार में पिन करें", settings: "सेटिंग खोलें", updated: "{name} अपडेट हो गया है" },
  id: { hello: "Halo!", thanks: "Terima kasih telah memasang {name}", pin: "Sematkan {name} ke bilah alat agar mudah ditemukan", settings: "Buka pengaturan", updated: "{name} telah diperbarui" },
  vi: { hello: "Xin chào!", thanks: "Cảm ơn bạn đã cài đặt {name}", pin: "Ghim {name} lên thanh công cụ để tìm nhanh hơn", settings: "Mở cài đặt", updated: "{name} đã được cập nhật" },
  th: { hello: "สวัสดี!", thanks: "ขอบคุณที่ติดตั้ง {name}", pin: "ปักหมุด {name} ไว้บนแถบเครื่องมือเพื่อหาได้เร็วขึ้น", settings: "เปิดการตั้งค่า", updated: "อัปเดต {name} แล้ว" },
  ja: { hello: "こんにちは！", thanks: "{name} をインストールしていただきありがとうございます", pin: "すぐ見つけられるよう、{name} をツールバーにピン留めしてください", settings: "設定を開く", updated: "{name} が更新されました" },
  ko: { hello: "안녕하세요!", thanks: "{name}을(를) 설치해 주셔서 감사합니다", pin: "{name}을(를) 툴바에 고정하면 빠르게 찾을 수 있어요", settings: "설정 열기", updated: "{name}이(가) 업데이트되었습니다" },
  zh: { hello: "你好！", thanks: "感谢安装 {name}", pin: "将 {name} 固定到工具栏，方便快速找到", settings: "打开设置", updated: "{name} 已更新" },
  "zh-TW": { hello: "你好！", thanks: "感謝安裝 {name}", pin: "將 {name} 釘選到工具列，方便快速找到", settings: "開啟設定", updated: "{name} 已更新" },
};

export const WELCOME_LANGUAGES = Object.keys(WELCOME_STRINGS);

/** The built-in language that best matches a browser language tag such as `pt-BR`, `zh-Hant-TW` or `nb`. */
export function pickWelcomeLanguage(tag: string | undefined): string {
  const t = (tag ?? "").replace("_", "-");
  if (WELCOME_STRINGS[t]) return t;
  if (/^zh-(tw|hk|mo|hant)/i.test(t)) return "zh-TW";
  const base = t.split("-")[0]!.toLowerCase();
  if (base === "no" || base === "nn") return "nb";
  return WELCOME_STRINGS[base] ? base : "en";
}
