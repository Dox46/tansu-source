// Words for the built-in exclusions in Settings > Search. Other languages
// fall back to English.

const en = {
  builtinTitle: "Built-in exclusions",
  builtinHint: "Caches, temporary files and app data that change all the time. Turn one off to search it too.",
};

export type FixKey = keyof typeof en;

const fr: Record<FixKey, string> = {
  builtinTitle: "Exclusions intégrées",
  builtinHint: "Caches, fichiers temporaires et données d'applications qui changent sans arrêt. Désactivez-en une pour y chercher aussi.",
};

export const FIX: Record<string, Partial<Record<FixKey, string>>> = { en, fr };
