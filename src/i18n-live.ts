// Words for the search syntax added with OR, brackets, phrases, negated
// filters, created: and has:; text recognition on each system; live change
// tracking; and updates that are downloaded by hand.

const en = {
  h_or: "Either one; OR also works",
  h_group: "Brackets group alternatives",
  h_phrase: "This exact phrase, in the name or the content",
  h_not: "A minus before any filter leaves those files out",
  h_range: "Between two dates. Also >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Creation date, with the same values as modified:",
  h_has: "Files with a note. Also has:tag and has:rating",
  ocrMac: "Reads text in screenshots, scans and photos with the text recognition built into macOS. Languages: {langs}. Scanned PDFs are not read on a Mac.",
  ocrMacNone: "Text recognition is not available on this version of macOS.",
  ocrLinux: "Reads text in screenshots, scans and photos with Tesseract. Languages: {langs}. For more, install their tesseract-ocr packages (such as tesseract-ocr-fra), then restart Tansu. Scanned PDFs also need poppler-utils.",
  ocrLinuxMissing: "To read text in screenshots, scans and photos, install Tesseract, then restart Tansu: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) or sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "Changes show up within seconds. A full check also runs every 30 minutes.",
  watchLimit: "Linux lets Tansu watch at most {n} folders, so some changes wait for the next check (every 5 minutes). To raise the limit: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "These folders are checked every 5 minutes instead of live: {folders}",
  updManual: "A new version is available",
};

export type LiveKey = keyof typeof en;
type Table = Record<LiveKey, string>;

const fr: Table = {
  h_or: "L'un ou l'autre ; OR marche aussi",
  h_group: "Les parenthèses regroupent les choix",
  h_phrase: "Cette phrase exacte, dans le nom ou le contenu",
  h_not: "Un moins devant n'importe quel filtre exclut ces fichiers",
  h_range: "Entre deux dates. Aussi >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Date de création, avec les mêmes valeurs que modified:",
  h_has: "Fichiers avec une note. Aussi has:tag et has:rating",
  ocrMac: "Lit le texte des captures d'écran, des scans et des photos avec la reconnaissance de texte intégrée à macOS. Langues : {langs}. Les PDF scannés ne sont pas lus sur Mac.",
  ocrMacNone: "La reconnaissance de texte n'est pas disponible sur cette version de macOS.",
  ocrLinux: "Lit le texte des captures d'écran, des scans et des photos avec Tesseract. Langues : {langs}. Pour en ajouter, installez leurs paquets tesseract-ocr (par exemple tesseract-ocr-fra), puis redémarrez Tansu. Les PDF scannés demandent aussi poppler-utils.",
  ocrLinuxMissing: "Pour lire le texte des captures d'écran, des scans et des photos, installez Tesseract, puis redémarrez Tansu : sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) ou sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "Les changements apparaissent en quelques secondes. Une vérification complète a aussi lieu toutes les 30 minutes.",
  watchLimit: "Linux laisse Tansu surveiller au plus {n} dossiers : certains changements attendent la prochaine vérification (toutes les 5 minutes). Pour relever la limite : echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "Ces dossiers sont vérifiés toutes les 5 minutes au lieu d'en direct : {folders}",
  updManual: "Une nouvelle version est disponible",
};

const es: Table = {
  h_or: "Uno u otro; OR también funciona",
  h_group: "Los paréntesis agrupan alternativas",
  h_phrase: "Esta frase exacta, en el nombre o el contenido",
  h_not: "Un signo menos delante de cualquier filtro excluye esos archivos",
  h_range: "Entre dos fechas. También >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Fecha de creación, con los mismos valores que modified:",
  h_has: "Archivos con una nota. También has:tag y has:rating",
  ocrMac: "Lee el texto de capturas de pantalla, escaneos y fotos con el reconocimiento de texto integrado en macOS. Idiomas: {langs}. Los PDF escaneados no se leen en Mac.",
  ocrMacNone: "El reconocimiento de texto no está disponible en esta versión de macOS.",
  ocrLinux: "Lee el texto de capturas de pantalla, escaneos y fotos con Tesseract. Idiomas: {langs}. Para añadir más, instala sus paquetes tesseract-ocr (por ejemplo tesseract-ocr-spa) y reinicia Tansu. Los PDF escaneados también necesitan poppler-utils.",
  ocrLinuxMissing: "Para leer el texto de capturas de pantalla, escaneos y fotos, instala Tesseract y reinicia Tansu: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) o sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "Los cambios aparecen en pocos segundos. También se hace una revisión completa cada 30 minutos.",
  watchLimit: "Linux deja que Tansu vigile como máximo {n} carpetas, así que algunos cambios esperan a la próxima revisión (cada 5 minutos). Para subir el límite: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "Estas carpetas se revisan cada 5 minutos en lugar de en directo: {folders}",
  updManual: "Hay una nueva versión disponible",
};

const pt: Table = {
  h_or: "Um ou outro; OR também funciona",
  h_group: "Parênteses agrupam alternativas",
  h_phrase: "Esta frase exata, no nome ou no conteúdo",
  h_not: "Um sinal de menos antes de qualquer filtro exclui esses arquivos",
  h_range: "Entre duas datas. Também >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Data de criação, com os mesmos valores de modified:",
  h_has: "Arquivos com uma nota. Também has:tag e has:rating",
  ocrMac: "Lê o texto de capturas de tela, digitalizações e fotos com o reconhecimento de texto do macOS. Idiomas: {langs}. PDFs digitalizados não são lidos no Mac.",
  ocrMacNone: "O reconhecimento de texto não está disponível nesta versão do macOS.",
  ocrLinux: "Lê o texto de capturas de tela, digitalizações e fotos com o Tesseract. Idiomas: {langs}. Para mais, instale os pacotes tesseract-ocr deles (por exemplo tesseract-ocr-por) e reinicie o Tansu. PDFs digitalizados também precisam do poppler-utils.",
  ocrLinuxMissing: "Para ler o texto de capturas de tela, digitalizações e fotos, instale o Tesseract e reinicie o Tansu: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) ou sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "As alterações aparecem em segundos. Uma verificação completa também roda a cada 30 minutos.",
  watchLimit: "O Linux deixa o Tansu acompanhar no máximo {n} pastas, então algumas alterações esperam a próxima verificação (a cada 5 minutos). Para aumentar o limite: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "Estas pastas são verificadas a cada 5 minutos em vez de ao vivo: {folders}",
  updManual: "Há uma nova versão disponível",
};

const de: Table = {
  h_or: "Das eine oder das andere; OR geht auch",
  h_group: "Klammern fassen Alternativen zusammen",
  h_phrase: "Genau diese Wortfolge, im Namen oder im Inhalt",
  h_not: "Ein Minus vor jedem Filter schließt diese Dateien aus",
  h_range: "Zwischen zwei Daten. Auch >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Erstellungsdatum, mit denselben Werten wie modified:",
  h_has: "Dateien mit einer Notiz. Auch has:tag und has:rating",
  ocrMac: "Liest Text in Screenshots, Scans und Fotos mit der in macOS eingebauten Texterkennung. Sprachen: {langs}. Gescannte PDFs werden auf dem Mac nicht gelesen.",
  ocrMacNone: "Texterkennung ist in dieser macOS-Version nicht verfügbar.",
  ocrLinux: "Liest Text in Screenshots, Scans und Fotos mit Tesseract. Sprachen: {langs}. Für weitere die passenden tesseract-ocr-Pakete installieren (etwa tesseract-ocr-deu) und Tansu neu starten. Gescannte PDFs brauchen außerdem poppler-utils.",
  ocrLinuxMissing: "Um Text in Screenshots, Scans und Fotos zu lesen, Tesseract installieren und Tansu neu starten: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) oder sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "Änderungen erscheinen nach wenigen Sekunden. Zusätzlich läuft alle 30 Minuten eine vollständige Prüfung.",
  watchLimit: "Linux lässt Tansu höchstens {n} Ordner beobachten, daher warten manche Änderungen auf die nächste Prüfung (alle 5 Minuten). Grenze anheben: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "Diese Ordner werden alle 5 Minuten statt live geprüft: {folders}",
  updManual: "Eine neue Version ist verfügbar",
};

const ru: Table = {
  h_or: "Одно или другое; OR тоже работает",
  h_group: "Скобки объединяют варианты",
  h_phrase: "Именно эта фраза, в имени или в содержимом",
  h_not: "Минус перед любым фильтром исключает эти файлы",
  h_range: "Между двумя датами. Также >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Дата создания, те же значения, что у modified:",
  h_has: "Файлы с заметкой. Также has:tag и has:rating",
  ocrMac: "Распознаёт текст на снимках экрана, сканах и фото встроенным в macOS распознаванием текста. Языки: {langs}. Отсканированные PDF на Mac не читаются.",
  ocrMacNone: "Распознавание текста недоступно в этой версии macOS.",
  ocrLinux: "Распознаёт текст на снимках экрана, сканах и фото с помощью Tesseract. Языки: {langs}. Чтобы добавить другие, установите их пакеты tesseract-ocr (например, tesseract-ocr-rus) и перезапустите Tansu. Для отсканированных PDF нужен также poppler-utils.",
  ocrLinuxMissing: "Чтобы распознавать текст на снимках экрана, сканах и фото, установите Tesseract и перезапустите Tansu: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) или sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "Изменения появляются в течение нескольких секунд. Полная проверка также идёт каждые 30 минут.",
  watchLimit: "Linux позволяет Tansu следить не более чем за {n} папками, поэтому часть изменений ждёт следующей проверки (каждые 5 минут). Чтобы поднять предел: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "Эти папки проверяются каждые 5 минут, а не сразу: {folders}",
  updManual: "Доступна новая версия",
};

const ar: Table = {
  h_or: "أحدهما؛ تعمل OR أيضًا",
  h_group: "الأقواس تجمع البدائل",
  h_phrase: "هذه العبارة بالضبط، في الاسم أو المحتوى",
  h_not: "علامة ناقص قبل أي عامل تصفية تستبعد تلك الملفات",
  h_range: "بين تاريخين. وأيضًا ‎>2026-06-01 و‎<2026 وlast-week وthis-month وthis-year",
  h_created: "تاريخ الإنشاء، بالقيم نفسها التي يقبلها modified:",
  h_has: "الملفات التي لها ملاحظة. وأيضًا has:tag وhas:rating",
  ocrMac: "يقرأ النص في لقطات الشاشة والمستندات الممسوحة والصور بميزة التعرف على النص المضمّنة في macOS. اللغات: {langs}. لا تُقرأ ملفات PDF الممسوحة على Mac.",
  ocrMacNone: "التعرف على النص غير متاح في هذا الإصدار من macOS.",
  ocrLinux: "يقرأ النص في لقطات الشاشة والمستندات الممسوحة والصور باستخدام Tesseract. اللغات: {langs}. لإضافة المزيد، ثبّت حزم tesseract-ocr الخاصة بها (مثل tesseract-ocr-ara)، ثم أعد تشغيل Tansu. تحتاج ملفات PDF الممسوحة أيضًا إلى poppler-utils.",
  ocrLinuxMissing: "لقراءة النص في لقطات الشاشة والمستندات الممسوحة والصور، ثبّت Tesseract ثم أعد تشغيل Tansu: sudo apt install tesseract-ocr (Ubuntu وDebian) أو sudo dnf install tesseract (Fedora) أو sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "تظهر التغييرات خلال ثوانٍ. ويجري فحص كامل أيضًا كل 30 دقيقة.",
  watchLimit: "يسمح Linux لـTansu بمراقبة {n} مجلدًا على الأكثر، لذا تنتظر بعض التغييرات الفحص التالي (كل 5 دقائق). لرفع الحد: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "تُفحص هذه المجلدات كل 5 دقائق بدلًا من المتابعة المباشرة: {folders}",
  updManual: "يتوفر إصدار جديد",
};

const hi: Table = {
  h_or: "इनमें से कोई एक; OR भी काम करता है",
  h_group: "कोष्ठक विकल्पों को समूह में रखते हैं",
  h_phrase: "यही वाक्यांश, नाम या सामग्री में",
  h_not: "किसी भी फ़िल्टर से पहले माइनस उन फ़ाइलों को बाहर रखता है",
  h_range: "दो तारीख़ों के बीच। साथ ही >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "बनाने की तारीख़, modified: जैसे ही मानों के साथ",
  h_has: "नोट वाली फ़ाइलें। साथ ही has:tag और has:rating",
  ocrMac: "macOS में बनी टेक्स्ट पहचान से स्क्रीनशॉट, स्कैन और फ़ोटो का टेक्स्ट पढ़ता है। भाषाएँ: {langs}। Mac पर स्कैन की गई PDF नहीं पढ़ी जातीं।",
  ocrMacNone: "macOS के इस संस्करण में टेक्स्ट पहचान उपलब्ध नहीं है।",
  ocrLinux: "Tesseract से स्क्रीनशॉट, स्कैन और फ़ोटो का टेक्स्ट पढ़ता है। भाषाएँ: {langs}। और भाषाओं के लिए उनके tesseract-ocr पैकेज इंस्टॉल करें (जैसे tesseract-ocr-hin), फिर Tansu फिर से शुरू करें। स्कैन की गई PDF के लिए poppler-utils भी चाहिए।",
  ocrLinuxMissing: "स्क्रीनशॉट, स्कैन और फ़ोटो का टेक्स्ट पढ़ने के लिए Tesseract इंस्टॉल करें, फिर Tansu फिर से शुरू करें: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora) या sudo pacman -S tesseract tesseract-data-eng (Arch)।",
  watchLive: "बदलाव कुछ ही सेकंड में दिखते हैं। हर 30 मिनट में पूरी जाँच भी होती है।",
  watchLimit: "Linux, Tansu को अधिकतम {n} फ़ोल्डरों पर नज़र रखने देता है, इसलिए कुछ बदलाव अगली जाँच (हर 5 मिनट) का इंतज़ार करते हैं। सीमा बढ़ाने के लिए: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "इन फ़ोल्डरों की जाँच तुरंत नहीं, हर 5 मिनट में होती है: {folders}",
  updManual: "नया संस्करण उपलब्ध है",
};

const zh: Table = {
  h_or: "二者之一；也可以用 OR",
  h_group: "括号用于组合多个选项",
  h_phrase: "完全一致的短语，位于名称或内容中",
  h_not: "在任何筛选条件前加减号即可排除这些文件",
  h_range: "两个日期之间。也可用 >2026-06-01、<2026、last-week、this-month、this-year",
  h_created: "创建日期，取值与 modified: 相同",
  h_has: "带有备注的文件。也可用 has:tag 和 has:rating",
  ocrMac: "使用 macOS 内置的文字识别读取截图、扫描件和照片中的文字。语言：{langs}。在 Mac 上不读取扫描的 PDF。",
  ocrMacNone: "此版本的 macOS 不提供文字识别。",
  ocrLinux: "使用 Tesseract 读取截图、扫描件和照片中的文字。语言：{langs}。如需更多语言，请安装对应的 tesseract-ocr 软件包（例如 tesseract-ocr-chi-sim），然后重新启动 Tansu。扫描的 PDF 还需要 poppler-utils。",
  ocrLinuxMissing: "要读取截图、扫描件和照片中的文字，请安装 Tesseract，然后重新启动 Tansu：sudo apt install tesseract-ocr（Ubuntu、Debian）、sudo dnf install tesseract（Fedora）或 sudo pacman -S tesseract tesseract-data-eng（Arch）。",
  watchLive: "更改会在几秒内显示。每 30 分钟还会进行一次完整检查。",
  watchLimit: "Linux 最多允许 Tansu 监视 {n} 个文件夹，因此部分更改要等到下一次检查（每 5 分钟）。提高上限：echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "以下文件夹每 5 分钟检查一次，而不是实时：{folders}",
  updManual: "有新版本可用",
};

const ja: Table = {
  h_or: "どちらか一方。OR も使えます",
  h_group: "かっこで候補をまとめます",
  h_phrase: "このとおりの語句（名前または内容）",
  h_not: "どのフィルターでも前にマイナスを付けるとそのファイルを除外します",
  h_range: "2 つの日付の間。>2026-06-01、<2026、last-week、this-month、this-year も使えます",
  h_created: "作成日。modified: と同じ値が使えます",
  h_has: "メモのあるファイル。has:tag と has:rating も使えます",
  ocrMac: "macOS に組み込まれたテキスト認識で、スクリーンショット、スキャン、写真の文字を読み取ります。言語: {langs}。Mac ではスキャンした PDF は読み取りません。",
  ocrMacNone: "このバージョンの macOS ではテキスト認識を利用できません。",
  ocrLinux: "Tesseract で、スクリーンショット、スキャン、写真の文字を読み取ります。言語: {langs}。ほかの言語は tesseract-ocr パッケージ（例: tesseract-ocr-jpn）をインストールして Tansu を再起動してください。スキャンした PDF には poppler-utils も必要です。",
  ocrLinuxMissing: "スクリーンショット、スキャン、写真の文字を読み取るには、Tesseract をインストールして Tansu を再起動してください: sudo apt install tesseract-ocr（Ubuntu、Debian）、sudo dnf install tesseract（Fedora）、sudo pacman -S tesseract tesseract-data-eng（Arch）。",
  watchLive: "変更は数秒で反映されます。30 分ごとに全体の確認も行います。",
  watchLimit: "Linux では Tansu が監視できるフォルダーは最大 {n} 個のため、一部の変更は次の確認（5 分ごと）まで反映されません。上限を上げるには: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "次のフォルダーはリアルタイムではなく 5 分ごとに確認します: {folders}",
  updManual: "新しいバージョンがあります",
};

const ko: Table = {
  h_or: "둘 중 하나. OR도 됩니다",
  h_group: "괄호로 대안을 묶습니다",
  h_phrase: "이름이나 내용에 있는 이 문구 그대로",
  h_not: "어떤 필터든 앞에 빼기를 붙이면 그 파일을 제외합니다",
  h_range: "두 날짜 사이. >2026-06-01, <2026, last-week, this-month, this-year도 됩니다",
  h_created: "만든 날짜. modified:와 같은 값을 씁니다",
  h_has: "메모가 있는 파일. has:tag와 has:rating도 됩니다",
  ocrMac: "macOS에 내장된 텍스트 인식으로 스크린샷, 스캔, 사진의 텍스트를 읽습니다. 언어: {langs}. Mac에서는 스캔한 PDF를 읽지 않습니다.",
  ocrMacNone: "이 버전의 macOS에서는 텍스트 인식을 사용할 수 없습니다.",
  ocrLinux: "Tesseract로 스크린샷, 스캔, 사진의 텍스트를 읽습니다. 언어: {langs}. 다른 언어는 해당 tesseract-ocr 패키지(예: tesseract-ocr-kor)를 설치한 뒤 Tansu를 다시 시작하세요. 스캔한 PDF에는 poppler-utils도 필요합니다.",
  ocrLinuxMissing: "스크린샷, 스캔, 사진의 텍스트를 읽으려면 Tesseract를 설치한 뒤 Tansu를 다시 시작하세요: sudo apt install tesseract-ocr(Ubuntu, Debian), sudo dnf install tesseract(Fedora) 또는 sudo pacman -S tesseract tesseract-data-eng(Arch).",
  watchLive: "변경 사항이 몇 초 안에 나타납니다. 30분마다 전체 확인도 합니다.",
  watchLimit: "Linux에서는 Tansu가 최대 {n}개 폴더만 지켜볼 수 있어 일부 변경은 다음 확인(5분마다)까지 기다립니다. 한도를 올리려면: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "다음 폴더는 실시간 대신 5분마다 확인합니다: {folders}",
  updManual: "새 버전을 사용할 수 있습니다",
};

const id: Table = {
  h_or: "Salah satunya; OR juga bisa",
  h_group: "Tanda kurung mengelompokkan pilihan",
  h_phrase: "Frasa persis ini, di nama atau isi",
  h_not: "Tanda minus di depan filter apa pun mengecualikan file tersebut",
  h_range: "Di antara dua tanggal. Juga >2026-06-01, <2026, last-week, this-month, this-year",
  h_created: "Tanggal dibuat, dengan nilai yang sama seperti modified:",
  h_has: "File yang punya catatan. Juga has:tag dan has:rating",
  ocrMac: "Membaca teks di tangkapan layar, hasil pindaian, dan foto dengan pengenalan teks bawaan macOS. Bahasa: {langs}. PDF hasil pindaian tidak dibaca di Mac.",
  ocrMacNone: "Pengenalan teks tidak tersedia di versi macOS ini.",
  ocrLinux: "Membaca teks di tangkapan layar, hasil pindaian, dan foto dengan Tesseract. Bahasa: {langs}. Untuk bahasa lain, pasang paket tesseract-ocr-nya (misalnya tesseract-ocr-ind), lalu mulai ulang Tansu. PDF hasil pindaian juga memerlukan poppler-utils.",
  ocrLinuxMissing: "Untuk membaca teks di tangkapan layar, hasil pindaian, dan foto, pasang Tesseract, lalu mulai ulang Tansu: sudo apt install tesseract-ocr (Ubuntu, Debian), sudo dnf install tesseract (Fedora), atau sudo pacman -S tesseract tesseract-data-eng (Arch).",
  watchLive: "Perubahan muncul dalam hitungan detik. Pemeriksaan penuh juga berjalan setiap 30 menit.",
  watchLimit: "Linux membatasi Tansu memantau paling banyak {n} folder, jadi sebagian perubahan menunggu pemeriksaan berikutnya (setiap 5 menit). Untuk menaikkan batas: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-tansu.conf && sudo sysctl --system",
  watchPartial: "Folder ini diperiksa setiap 5 menit, bukan langsung: {folders}",
  updManual: "Versi baru tersedia",
};

export const LIVE: Record<string, Table> = { en, fr, es, pt, de, ru, ar, hi, zh, ja, ko, id };
