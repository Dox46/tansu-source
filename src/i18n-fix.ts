// Words for the built-in exclusions in Settings > Search.

const en = {
  builtinTitle: "Built-in exclusions",
  builtinHint: "Caches, temporary files and app data that change all the time. Turn one off to search it too.",
};

export type FixKey = keyof typeof en;

const fr: Record<FixKey, string> = {
  builtinTitle: "Exclusions intégrées",
  builtinHint: "Caches, fichiers temporaires et données d'applications qui changent sans arrêt. Désactivez-en une pour y chercher aussi.",
};

const es: Record<FixKey, string> = {
  builtinTitle: "Exclusiones integradas",
  builtinHint: "Cachés, archivos temporales y datos de aplicaciones que cambian todo el tiempo. Desactiva una para buscar también en ella.",
};
const pt: Record<FixKey, string> = {
  builtinTitle: "Exclusões integradas",
  builtinHint: "Caches, arquivos temporários e dados de aplicativos que mudam o tempo todo. Desative uma para pesquisar nela também.",
};
const de: Record<FixKey, string> = {
  builtinTitle: "Eingebaute Ausschlüsse",
  builtinHint: "Caches, temporäre Dateien und App-Daten, die sich ständig ändern. Schalten Sie einen aus, um auch dort zu suchen.",
};
const ru: Record<FixKey, string> = {
  builtinTitle: "Встроенные исключения",
  builtinHint: "Кэши, временные файлы и данные приложений, которые постоянно меняются. Отключите исключение, чтобы искать и там.",
};
const ar: Record<FixKey, string> = {
  builtinTitle: "الاستثناءات المدمجة",
  builtinHint: "ذاكرات التخزين المؤقت والملفات المؤقتة وبيانات التطبيقات التي تتغير باستمرار. أوقف أحدها للبحث فيه أيضًا.",
};
const hi: Record<FixKey, string> = {
  builtinTitle: "बिल्ट-इन बहिष्करण",
  builtinHint: "कैश, अस्थायी फ़ाइलें और ऐप डेटा जो लगातार बदलते रहते हैं। किसी एक को बंद करें ताकि उसमें भी खोजा जा सके।",
};
const zh: Record<FixKey, string> = {
  builtinTitle: "内置排除项",
  builtinHint: "缓存、临时文件和不断变化的应用数据。关闭其中一项即可在其中搜索。",
};
const ja: Record<FixKey, string> = {
  builtinTitle: "組み込みの除外",
  builtinHint: "キャッシュ、一時ファイル、常に変化するアプリのデータです。オフにすると、そこも検索します。",
};
const ko: Record<FixKey, string> = {
  builtinTitle: "기본 제외 항목",
  builtinHint: "캐시, 임시 파일, 계속 바뀌는 앱 데이터입니다. 하나를 끄면 그 안도 검색합니다.",
};
const id: Record<FixKey, string> = {
  builtinTitle: "Pengecualian bawaan",
  builtinHint: "Cache, file sementara, dan data aplikasi yang terus berubah. Matikan salah satunya untuk ikut mencarinya.",
};

export const FIX: Record<string, Partial<Record<FixKey, string>>> = { en, fr, es, pt, de, ru, ar, hi, zh, ja, ko, id };
