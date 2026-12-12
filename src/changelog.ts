// What changed in each version, newest first. Shown in "What's new" and
// once after an update. Languages without their own text use English.

export type Release = { version: string; date: string; notes: Record<string, string[]> };

export const CHANGELOG: Release[] = [
  {
    version: "0.8.0",
    date: "2026-12-11",
    notes: {
      en: [
        "Tansu is now open source, under the GPL-3.0 licence.",
        "A new three-pane window: places, file types, tags and folders on the left; results in the middle; every action on the right.",
        "Coloured tags, star ratings and private notes on any file.",
        "The preview opens in a large frame. Scans open as images, with their recognised text marked as such.",
        "Light and dark mode. Settings open in a large frame.",
        "Saved searches.",
        "A Raycast-style quick bar: apps, calculator, units and time zones, emoji, clipboard history (password managers' copies are never kept), web search, favourites, a hotkey and alias for any item, and Ctrl+K for every action.",
        "Tansu Island (Windows): a dynamic island at the top of the screen, with music and lyrics, timers, weather, clipboard, notes, calendar, file shelf and more. Based on Atoll (MIT).",
        "A new logo, and a liquid glass design: translucent panes lit from above, soft depth and springy motion.",
        "Files are tracked live: changes show up within seconds.",
        "Search syntax: OR, \"exact phrases\", tag:, rating:, has:, created: and date ranges.",
        "More relevant results and faster indexing; caches and temporary files are left out.",
        "Text recognition on macOS (images) and Linux (Tesseract).",
        "Back up and restore your settings.",
      ],
      fr: [
        "Tansu est désormais open source, sous licence GPL-3.0.",
        "Une nouvelle fenêtre en trois volets : lieux, types de fichiers, tags et dossiers à gauche ; résultats au centre ; toutes les actions à droite.",
        "Tags en couleur, notes en étoiles et notes personnelles sur n'importe quel fichier.",
        "L'aperçu s'ouvre dans un grand cadre. Les scans s'ouvrent comme des images, leur texte reconnu étant signalé comme tel.",
        "Mode clair et sombre. Les réglages s'ouvrent dans un grand cadre.",
        "Recherches enregistrées.",
        "Une barre rapide façon Raycast : applications, calculatrice, unités et fuseaux horaires, emojis, historique du presse-papiers (les copies des gestionnaires de mots de passe ne sont jamais gardées), recherche web, favoris, un raccourci et un alias pour chaque élément, et Ctrl+K pour toutes les actions.",
        "Tansu Island (Windows) : une île dynamique en haut de l'écran, avec musique et paroles, minuteurs, météo, presse-papiers, notes, calendrier, étagère de fichiers et plus. Basée sur Atoll (MIT).",
        "Un nouveau logo et un design en verre liquide : volets translucides éclairés par le haut, profondeur douce et mouvements souples.",
        "Suivi des fichiers en direct : les changements apparaissent en quelques secondes.",
        "Syntaxe de recherche : OR, \"phrases exactes\", tag:, rating:, has:, created: et plages de dates.",
        "Des résultats plus pertinents et une indexation plus rapide ; caches et fichiers temporaires sont écartés.",
        "Reconnaissance de texte sur macOS (images) et Linux (Tesseract).",
        "Sauvegarde et restauration des réglages.",
      ],
    },
  },
  {
    version: "0.7.1",
    date: "2026-12-09",
    notes: {
      en: [
        "Code files saved with Windows line endings are shown in colour too.",
        "PDFs that need a password are listed as password protected instead of being treated as empty. PDFs that only block printing or copying are read.",
      ],
      fr: [
        "Les fichiers de code enregistrés avec des fins de ligne Windows s'affichent aussi en couleur.",
        "Les PDF qui demandent un mot de passe sont indiqués comme protégés, au lieu d'être pris pour des fichiers vides. Les PDF qui bloquent seulement l'impression ou la copie sont lus.",
      ],
    },
  },
  {
    version: "0.7.0",
    date: "2026-12-09",
    notes: {
      en: [
        "Sift is now called Tansu: another app already used the name.",
        "Code files are shown in colour in the preview, like in a code editor, with the words found still marked.",
        "“Why can't I find a file?” (in Help, or when a search finds nothing): choose a file or drop it on the window, and Tansu says how it sees it, with the fix when there is one: include its folder, stop excluding it, scan now or try again.",
        "“N could not be read” in the status line opens the list of those files, with the reason in plain words (password protected, in the cloud, damaged, took too long…), Open and Show in folder, and Try again.",
        "Indexing pauses on battery and, on Windows, while a full-screen app, game or presentation is in front, and goes on by itself afterwards. Pause it yourself from the status line or Settings. Searching keeps working.",
        "Tansu checks its index when it starts. If it is damaged, Tansu sets it aside, starts again and reads your files anew, keeping your folders. Settings > Rebuild the index does the same on request.",
        "Drives and network folders: files on a drive that is not connected are marked “Not connected”, and Tansu says so instead of failing to open them. When the drive comes back, Tansu reads it again within a minute. Network shares and external drives are read more gently.",
        "PDFs in the preview show their pages simply, without a toolbar, and Ctrl+F finds words in them.",
        "New formats: OpenDocument (.odt, .ods, .odp), EPUB books, Outlook messages (.msg), older Word, Excel and PowerPoint files (.doc, .xls, .ppt) and .xlsb workbooks.",
        "Date filters (today, this week…) follow your time zone.",
        "OneDrive and iCloud files that are not on this computer are no longer downloaded by indexing: they are found by name.",
        "In the quick-search bar, the right arrow opens the preview.",
      ],
      fr: [
        "Sift s'appelle désormais Tansu : une autre application utilisait déjà ce nom.",
        "Les fichiers de code s'affichent en couleur dans l'aperçu, comme dans un éditeur, avec les mots trouvés toujours surlignés.",
        "« Pourquoi je ne trouve pas un fichier ? » (dans l'Aide, ou quand une recherche ne trouve rien) : choisissez un fichier ou déposez-le sur la fenêtre, et Tansu explique comment il le voit, avec la solution s'il y en a une : inclure son dossier, ne plus l'exclure, analyser maintenant ou réessayer.",
        "« N illisibles », dans la barre d'état, ouvre la liste de ces fichiers, avec la raison en mots simples (protégé par mot de passe, dans le cloud, endommagé, lecture trop longue…), Ouvrir, Afficher dans le dossier, et Réessayer.",
        "L'indexation se met en pause sur batterie et, sous Windows, quand une application, un jeu ou une présentation est en plein écran, puis reprend toute seule. Mettez-la en pause vous-même depuis la barre d'état ou les Réglages. La recherche continue de fonctionner.",
        "Tansu vérifie son index au démarrage. S'il est endommagé, Tansu le met de côté, repart de zéro et relit vos fichiers en gardant vos dossiers. Réglages > Reconstruire l'index fait de même à la demande.",
        "Disques et dossiers réseau : les fichiers d'un disque non connecté sont marqués « Non connecté », et Tansu le dit au lieu d'échouer à les ouvrir. Quand le disque revient, Tansu le relit en moins d'une minute. Les partages réseau et disques externes sont lus plus en douceur.",
        "Dans l'aperçu, les PDF montrent simplement leurs pages, sans barre d'outils, et Ctrl+F y cherche des mots.",
        "Nouveaux formats : OpenDocument (.odt, .ods, .odp), livres EPUB, messages Outlook (.msg), anciens fichiers Word, Excel et PowerPoint (.doc, .xls, .ppt) et classeurs .xlsb.",
        "Les filtres de date (aujourd'hui, cette semaine…) suivent votre fuseau horaire.",
        "Les fichiers OneDrive et iCloud absents de cet ordinateur ne sont plus téléchargés par l'indexation : on les retrouve par leur nom.",
        "Dans la barre de recherche rapide, la flèche droite ouvre l'aperçu.",
      ],
    },
  },
  {
    version: "0.6.0",
    date: "2026-12-09",
    notes: {
      en: [
        "The preview shows the file as it looks: PDFs in a real PDF viewer at the page that matched, Word documents with their layout, spreadsheets as tables with their sheets, slides as they are drawn, and pictures, videos and sound as themselves. Switch to Text to see the matches marked.",
        "The quick-search bar is narrower, like other launchers, shows only the list of results, and is as tall as the results need.",
        "In the quick-search bar, the right arrow (at the end of what you typed) shows the selected file large, in a window of its own; the up and down arrows go through the results, and the left arrow or Esc closes it.",
        "Drag a result from Tansu into another app (an e-mail, a chat, a folder) to drop the file itself.",
        "“Search in this folder” in the preview keeps your words and looks only in that file's folder.",
        "Pin the files you come back to: they stay at the top of the start screen.",
        "Ctrl+F finds words inside the file shown in the preview, with Enter to go to the next one.",
      ],
      fr: [
        "L'aperçu montre le fichier tel qu'il est : les PDF dans une vraie visionneuse PDF, à la page trouvée, les documents Word avec leur mise en page, les tableurs en tableau avec leurs feuilles, les présentations avec leurs vraies diapositives, et les images, vidéos et sons tels quels. Passez en mode Texte pour voir les correspondances surlignées.",
        "La barre de recherche rapide est plus étroite, comme les autres lanceurs, n'affiche que la liste des résultats et prend juste la hauteur nécessaire.",
        "Dans la barre de recherche rapide, la flèche droite (à la fin du texte tapé) affiche le fichier sélectionné en grand, dans sa propre fenêtre ; les flèches haut et bas passent d'un résultat à l'autre, et la flèche gauche ou Échap la ferme.",
        "Glissez un résultat de Tansu vers une autre application (un e-mail, une discussion, un dossier) pour y déposer le fichier lui-même.",
        "« Chercher dans ce dossier », dans l'aperçu, garde vos mots et ne cherche que dans le dossier de ce fichier.",
        "Épinglez les fichiers que vous rouvrez souvent : ils restent en haut de l'écran d'accueil.",
        "Ctrl+F cherche des mots dans le fichier affiché dans l'aperçu ; Entrée passe au suivant.",
      ],
    },
  },
  {
    version: "0.5.0",
    date: "2026-12-09",
    notes: {
      en: [
        "Saved e-mails (.eml) are searchable: subject, sender, recipients, date, message text and attachment names. Filter them with type:email.",
        "Zip archives: Tansu lists the files inside, so a document packed in a zip is found by its name, and reads the text documents it holds.",
        "RTF documents are read properly, in every code page, instead of showing formatting codes.",
        "Recent searches appear above your recent files. They stay on this computer, and Clear forgets them.",
      ],
      fr: [
        "Les e-mails enregistrés (.eml) sont cherchables : objet, expéditeur, destinataires, date, texte du message et noms des pièces jointes. Filtrez-les avec type:email.",
        "Archives ZIP : Tansu liste les fichiers qu'elles contiennent, donc un document rangé dans un zip se retrouve par son nom, et lit les documents texte qu'elles renferment.",
        "Les documents RTF sont lus correctement, quel que soit leur encodage, au lieu d'afficher des codes de mise en forme.",
        "Les recherches récentes s'affichent au-dessus de vos fichiers récents. Elles restent sur cet ordinateur, et « Effacer » les oublie.",
      ],
    },
  },
  {
    version: "0.4.0",
    date: "2026-12-09",
    notes: {
      en: [
        "Scanned PDFs: when a PDF holds pictures of pages rather than text, Tansu reads each page, so scanned contracts and letters are found by their words.",
        "Similar files: choose “Similar files” in the preview to see documents about the same subject, in any language, and pictures that look alike. Copies of the same file show up first.",
        "Quick search shortcut: choose your own key combination in Settings. If another app already uses it, Tansu says so and picks a free one at start.",
        "Excluded folders: tell Tansu which folders to skip. In code projects, build and download folders listed in .gitignore are skipped too.",
        "Searching stays fast while Tansu is still analyzing your files.",
        "When filters hide every result, Tansu says so and offers to search all files.",
        "PDFs no longer show unreadable characters in the preview.",
      ],
      fr: [
        "PDF scannés : quand un PDF contient des images de pages au lieu de texte, Tansu lit chaque page. Les contrats et courriers scannés se retrouvent par leurs mots.",
        "Fichiers similaires : choisissez « Fichiers similaires » dans l'aperçu pour voir les documents qui traitent du même sujet, dans toutes les langues, et les images qui se ressemblent. Les copies d'un même fichier apparaissent en premier.",
        "Raccourci de recherche rapide : choisissez votre propre combinaison dans les Réglages. Si une autre application l'utilise déjà, Tansu le signale et en prend une libre au démarrage.",
        "Dossiers exclus : indiquez à Tansu les dossiers à ignorer. Dans les projets de code, les dossiers de build et de téléchargement listés dans le .gitignore sont aussi ignorés.",
        "La recherche reste rapide pendant que Tansu analyse encore vos fichiers.",
        "Quand les filtres masquent tous les résultats, Tansu le dit et propose de chercher dans tous les fichiers.",
        "Les PDF n'affichent plus de caractères illisibles dans l'aperçu.",
      ],
    },
  },
  {
    version: "0.3.0",
    date: "2026-12-09",
    notes: {
      en: [
        "Photo search: describe a picture in any language, such as “lake at sunset”, and Tansu finds it. Turn it on in Settings.",
        "Text in images: Tansu reads screenshots, scans and photos of documents, so a receipt or a whiteboard is found by its words.",
        "A new welcome screen lets you choose exactly which folders Tansu may index.",
        "Clearer, more consistent wording throughout the app.",
        "Search results refresh automatically when semantic or photo search becomes ready.",
      ],
      fr: [
        "Recherche dans les photos : décrivez une image dans n'importe quelle langue, par exemple « lac au coucher du soleil », et Tansu la retrouve. À activer dans les Réglages.",
        "Texte dans les images : Tansu lit les captures d'écran, les scans et les photos de documents. Un ticket ou un tableau blanc se retrouve par ses mots.",
        "Un nouvel écran d'accueil vous permet de choisir précisément les dossiers que Tansu peut indexer.",
        "Des textes plus clairs et plus cohérents dans toute l'application.",
        "Les résultats se mettent à jour d'eux-mêmes quand la recherche sémantique ou photo devient prête.",
      ],
    },
  },
  {
    version: "0.2.0",
    date: "2026-12-09",
    notes: {
      en: [
        "A search bar over any window: press Ctrl+Alt+Space, type, press Enter.",
        "A preview beside the results, with the words found marked and page numbers.",
        "Filters by type and date, and search operators such as ext:pdf or modified:30d.",
        "Thumbnails for photos and videos.",
        "A frosted glass look on Windows 11.",
        "Updates install by themselves, and this list shows what changed.",
      ],
      fr: [
        "Une barre de recherche par-dessus n'importe quelle fenêtre : Ctrl+Alt+Espace, tapez, Entrée.",
        "Un aperçu à côté des résultats, avec les mots trouvés surlignés et les numéros de page.",
        "Des filtres par type et par date, et des opérateurs comme ext:pdf ou modified:30d.",
        "Des miniatures pour les photos et les vidéos.",
        "Un effet de verre dépoli sous Windows 11.",
        "Les mises à jour s'installent toutes seules, et cette liste montre ce qui a changé.",
      ],
    },
  },
  {
    version: "0.1.0",
    date: "2026-12-08",
    notes: {
      en: ["First version: find files by what is inside them, in any language, by their words or their meaning."],
      fr: ["Première version : retrouvez vos fichiers par leur contenu, dans toutes les langues, par leurs mots ou leur sens."],
    },
  },
];
