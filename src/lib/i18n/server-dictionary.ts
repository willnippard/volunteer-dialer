import { getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/locale";

export async function getServerDictionary(): Promise<Dictionary> {
  return getDictionary(await getLocale());
}
