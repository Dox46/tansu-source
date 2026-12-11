// Places for time zone questions ("3pm in Tokyo"): about 170 cities, a few
// countries and the usual abbreviations, each with its IANA time zone. Names
// are matched without accents and case; the other spellings after the first
// are the city's name in some of Tansu's languages. The first name, with a
// capital, is what Tansu shows.

const CITIES = `
New York|NYC|Nueva York|Nova Iorque|Nova York|Нью-Йорк|纽约|ニューヨーク|뉴욕|न्यूयॉर्क|نيويورك:America/New_York
Boston|Washington|Washington DC|Philadelphia|Philadelphie|Atlanta|Miami|Detroit|Toronto|Montreal|Montréal|Ottawa|Québec|Quebec:America/New_York
Chicago|Houston|Dallas|Austin|Minneapolis|New Orleans|Nouvelle-Orléans|Winnipeg|Mexico City|Ciudad de México|Mexico|México:America/Chicago
Denver|Calgary|Edmonton|Salt Lake City:America/Denver
Phoenix:America/Phoenix
Los Angeles|LA|San Francisco|SF|Seattle|San Diego|Las Vegas|Portland|Vancouver|Tijuana|Silicon Valley|San Jose|Лос-Анджелес|洛杉矶|ロサンゼルス|로스앤젤레스:America/Los_Angeles
Anchorage:America/Anchorage
Honolulu|Hawaii|Hawaï:Pacific/Honolulu
Halifax:America/Halifax
St. John's|Saint John's:America/St_Johns
Bogotá|Bogota|Lima|Quito|Panama|Panamá:America/Bogota
Caracas:America/Caracas
Santiago:America/Santiago
Buenos Aires:America/Argentina/Buenos_Aires
São Paulo|Sao Paulo|Rio de Janeiro|Rio|Brasília|Brasilia|Belo Horizonte|Montevideo:America/Sao_Paulo
Havana|La Havane|La Habana:America/Havana
Santo Domingo|San Juan|Puerto Rico:America/Puerto_Rico
Guatemala|San Salvador|Tegucigalpa|Managua|San José Costa Rica:America/Guatemala
La Paz:America/La_Paz
Asunción|Asuncion:America/Asuncion
Reykjavik|Reykjavík:Atlantic/Reykjavik
Azores|Açores:Atlantic/Azores
Cape Verde|Praia:Atlantic/Cape_Verde
London|Londres|Londra|Лондон|伦敦|ロンドン|런던|लंदन|لندن|Manchester|Birmingham|Edinburgh|Édimbourg|Glasgow|Belfast:Europe/London
Dublin|Dublín:Europe/Dublin
Lisbon|Lisbonne|Lisboa|Lissabon|Porto:Europe/Lisbon
Paris|París|Parigi|Париж|巴黎|パリ|파리|पेरिस|باريس|Lyon|Marseille|Toulouse|Nice|Bordeaux|Lille|Nantes|Strasbourg:Europe/Paris
Brussels|Bruxelles|Bruselas|Brüssel|Bruxelas:Europe/Brussels
Amsterdam|Rotterdam|The Hague|La Haye:Europe/Amsterdam
Luxembourg:Europe/Luxembourg
Berlin|Berlín|Берлин|柏林|ベルリン|베를린|Hamburg|Hambourg|Munich|München|Múnich|Frankfurt|Francfort|Cologne|Köln|Stuttgart|Düsseldorf:Europe/Berlin
Zurich|Zürich|Geneva|Genève|Ginebra|Genf|Bern|Berne|Basel|Bâle|Lausanne:Europe/Zurich
Vienna|Vienne|Viena|Wien|Вена:Europe/Vienna
Madrid|Мадрид|马德里|マドリード|마드리드|Barcelona|Barcelone|Valencia|Seville|Séville|Sevilla:Europe/Madrid
Rome|Roma|Rom|Рим|罗马|ローマ|로마|Milan|Milano|Mailand|Naples|Napoli|Turin|Torino|Florence|Firenze|Venice|Venise|Venezia:Europe/Rome
Monaco:Europe/Monaco
Copenhagen|Copenhague|Kopenhagen:Europe/Copenhagen
Oslo:Europe/Oslo
Stockholm|Estocolmo:Europe/Stockholm
Helsinki:Europe/Helsinki
Warsaw|Varsovie|Varsovia|Warschau|Kraków|Krakow|Cracovie:Europe/Warsaw
Prague|Praga|Prag|Praha:Europe/Prague
Budapest:Europe/Budapest
Bratislava:Europe/Bratislava
Ljubljana|Zagreb|Belgrade|Belgrado|Sarajevo:Europe/Belgrade
Athens|Athènes|Atenas|Athen|Αθήνα:Europe/Athens
Bucharest|Bucarest|Bukarest:Europe/Bucharest
Sofia:Europe/Sofia
Kyiv|Kiev|Kyïv|Київ|Киев|Odesa|Odessa:Europe/Kyiv
Riga|Vilnius|Tallinn:Europe/Riga
Minsk:Europe/Minsk
Moscow|Moscou|Moscú|Moskau|Moscovo|Москва|莫斯科|モスクワ|모스크바|मास्को|موسكو|Saint Petersburg|St Petersburg|Saint-Pétersbourg|Санкт-Петербург:Europe/Moscow
Istanbul|Estambul|İstanbul|Ankara:Europe/Istanbul
Cairo|Le Caire|El Cairo|Kairo|القاهرة:Africa/Cairo
Casablanca|Rabat|Marrakech:Africa/Casablanca
Algiers|Alger|Argel:Africa/Algiers
Tunis|Túnez:Africa/Tunis
Lagos|Abuja|Kinshasa:Africa/Lagos
Accra|Dakar|Abidjan|Bamako:Africa/Abidjan
Nairobi|Addis Ababa|Addis-Abeba|Dar es Salaam|Kampala:Africa/Nairobi
Johannesburg|Johannesbourg|Cape Town|Le Cap|Pretoria|Durban|Harare|Maputo:Africa/Johannesburg
Tel Aviv|Jerusalem|Jérusalem|Jerusalén:Asia/Jerusalem
Beirut|Beyrouth|بيروت:Asia/Beirut
Amman|عمان:Asia/Amman
Damascus|Damas|دمشق:Asia/Damascus
Baghdad|Bagdad|بغداد:Asia/Baghdad
Riyadh|Riyad|Riad|الرياض|Jeddah|Djeddah|جدة|Mecca|La Mecque|مكة|Kuwait|Koweït|الكويت|Doha|الدوحة|Manama:Asia/Riyadh
Dubai|Dubaï|دبي|Abu Dhabi|أبوظبي|Muscat|Mascate|مسقط:Asia/Dubai
Tehran|Téhéran|Teherán|طهران:Asia/Tehran
Kabul|Kaboul:Asia/Kabul
Karachi|Lahore|Islamabad:Asia/Karachi
Tashkent|Tachkent:Asia/Tashkent
Delhi|New Delhi|New Dehli|Dehli|Nueva Delhi|Nova Deli|Neu-Delhi|Дели|新德里|デリー|델리|दिल्ली|नई दिल्ली|نيودلهي|Mumbai|Bombay|मुंबई|Bangalore|Bengaluru|बेंगलुरु|Chennai|Madras|Kolkata|Calcutta|कोलकाता|Hyderabad|Pune|Ahmedabad|Jaipur|Lucknow|Chandigarh|Kochi|Goa|Vellore|Colombo:Asia/Kolkata
Kathmandu|Katmandou:Asia/Kathmandu
Dhaka|Dacca:Asia/Dhaka
Yangon|Rangoon:Asia/Yangon
Bangkok|Bangkok|曼谷|バンコク|방콕|Phnom Penh|Vientiane:Asia/Bangkok
Hanoi|Hanoï|Ho Chi Minh City|Saigon|Saïgon:Asia/Ho_Chi_Minh
Jakarta|Djakarta|Yakarta|Bandung|Surabaya:Asia/Jakarta
Bali|Denpasar|Makassar:Asia/Makassar
Kuala Lumpur|Singapore|Singapour|Singapur|新加坡|シンガポール|싱가포르:Asia/Singapore
Manila|Manille:Asia/Manila
Beijing|Pékin|Pekin|Pequim|Peking|Пекин|北京|ペキン|베이징|बीजिंग|بكين|Shanghai|上海|Shenzhen|深圳|Guangzhou|广州|Chengdu|成都|Wuhan|Hangzhou|Nanjing|Chongqing:Asia/Shanghai
Hong Kong|香港|Macau|Macao:Asia/Hong_Kong
Taipei|Taïpei|台北:Asia/Taipei
Seoul|Séoul|Seúl|Сеул|首尔|ソウル|서울|सियोल|سيول|Busan|부산:Asia/Seoul
Tokyo|Tokio|Tóquio|Токио|东京|東京|도쿄|टोक्यो|طوكيو|Osaka|大阪|Kyoto|京都|Yokohama|Nagoya|Sapporo|Fukuoka:Asia/Tokyo
Ulaanbaatar|Oulan-Bator:Asia/Ulaanbaatar
Vladivostok|Владивосток:Asia/Vladivostok
Novosibirsk|Новосибирск:Asia/Novosibirsk
Yekaterinburg|Ekaterinbourg|Екатеринбург:Asia/Yekaterinburg
Almaty:Asia/Almaty
Perth:Australia/Perth
Adelaide|Darwin:Australia/Adelaide
Brisbane:Australia/Brisbane
Sydney|Sídney|Сидней|悉尼|シドニー|시드니|Melbourne|Canberra|Hobart:Australia/Sydney
Auckland|Wellington|Christchurch:Pacific/Auckland
Fiji|Fidji|Suva:Pacific/Fiji
Tahiti|Papeete:Pacific/Tahiti
Nouméa|Noumea:Pacific/Noumea
Guam:Pacific/Guam
Réunion|Reunion|Saint-Denis de la Réunion:Indian/Reunion
Mauritius|Maurice|Port Louis:Indian/Mauritius
Martinique|Guadeloupe|Fort-de-France:America/Martinique
Cayenne:America/Cayenne
`;

const COUNTRIES = `
France|Frankreich|Francia|Франция|法国|フランス|프랑스|फ्रांस|فرنسا:Europe/Paris
UK|United Kingdom|Royaume-Uni|England|Angleterre|Reino Unido|Großbritannien|Великобритания|英国|イギリス|영국:Europe/London
Ireland|Irlande|Irlanda|Irland:Europe/Dublin
Portugal:Europe/Lisbon
Spain|Espagne|España|Espanha|Spanien|Испания|西班牙|スペイン|스페인:Europe/Madrid
Germany|Allemagne|Alemania|Alemanha|Deutschland|Германия|德国|ドイツ|독일:Europe/Berlin
Switzerland|Suisse|Suiza|Suíça|Schweiz:Europe/Zurich
Belgium|Belgique|Bélgica|Belgien:Europe/Brussels
Netherlands|Pays-Bas|Países Bajos|Holanda|Niederlande|Holland:Europe/Amsterdam
Italy|Italie|Italia|Itália|Italien|Италия|意大利|イタリア|이탈리아:Europe/Rome
Austria|Autriche|Österreich:Europe/Vienna
Poland|Pologne|Polonia|Polen:Europe/Warsaw
Greece|Grèce|Grecia|Griechenland:Europe/Athens
Sweden|Suède|Suecia|Schweden:Europe/Stockholm
Norway|Norvège|Noruega|Norwegen:Europe/Oslo
Denmark|Danemark|Dinamarca|Dänemark:Europe/Copenhagen
Finland|Finlande|Finlandia|Finnland:Europe/Helsinki
Ukraine|Ucrania|Ucrânia|Україна|Украина:Europe/Kyiv
Turkey|Turquie|Turquía|Türkei|Türkiye:Europe/Istanbul
Russia|Russie|Rusia|Rússia|Russland|Россия:Europe/Moscow
Israel|Israël:Asia/Jerusalem
Egypt|Égypte|Egipto|Egito|Ägypten|مصر:Africa/Cairo
Morocco|Maroc|Marruecos|Marrocos|Marokko|المغرب:Africa/Casablanca
Algeria|Algérie|Argelia|الجزائر:Africa/Algiers
Tunisia|Tunisie|Túnez|تونس:Africa/Tunis
Nigeria|Nigéria:Africa/Lagos
Senegal|Sénégal:Africa/Dakar
Ivory Coast|Côte d'Ivoire:Africa/Abidjan
Kenya:Africa/Nairobi
South Africa|Afrique du Sud|Sudáfrica|África do Sul|Südafrika:Africa/Johannesburg
Saudi Arabia|Arabie saoudite|Arabia Saudita|السعودية:Asia/Riyadh
UAE|Emirates|Émirats|الإمارات:Asia/Dubai
Qatar|قطر:Asia/Qatar
Iran:Asia/Tehran
Pakistan:Asia/Karachi
India|Inde|Indien|Índia|Индия|印度|インド|인도|भारत|الهند:Asia/Kolkata
Nepal|Népal:Asia/Kathmandu
Bangladesh:Asia/Dhaka
Sri Lanka:Asia/Colombo
Thailand|Thaïlande|Tailandia|Tailândia:Asia/Bangkok
Vietnam|Viêt Nam|Viet Nam:Asia/Ho_Chi_Minh
Indonesia|Indonésie|Indonesien:Asia/Jakarta
Malaysia|Malaisie|Malasia:Asia/Kuala_Lumpur
Philippines|Filipinas:Asia/Manila
China|Chine|Chiny|Китай|中国|中国|중국|चीन|الصين:Asia/Shanghai
Taiwan|台湾:Asia/Taipei
Korea|South Korea|Corée|Corea|Coreia|Korea|한국|韩国|韓国:Asia/Seoul
Japan|Japon|Japón|Japão|Japan|Япония|日本|일본|जापान|اليابان:Asia/Tokyo
Australia|Australie|Austrália|Australien:Australia/Sydney
New Zealand|Nouvelle-Zélande|Nueva Zelanda|Neuseeland:Pacific/Auckland
Brazil|Brésil|Brasil|Brasilien:America/Sao_Paulo
Argentina|Argentine|Argentinien:America/Argentina/Buenos_Aires
Chile|Chili:America/Santiago
Colombia|Colombie|Kolumbien:America/Bogota
Peru|Pérou|Perú:America/Lima
Iceland|Islande|Islandia|Island:Atlantic/Reykjavik
`;

// Abbreviations people write after a time. The zone keeps its daylight
// saving rules, so "EST" in July gives New York's summer time, which is
// what people mean.
const ABBREVIATIONS = `
UTC|GMT|Z|Zulu:UTC
ET|EST|EDT|Eastern:America/New_York
CT|CST|CDT|Central:America/Chicago
MT|MST|MDT|Mountain:America/Denver
PT|PST|PDT|Pacific:America/Los_Angeles
AKST|AKDT:America/Anchorage
HST:Pacific/Honolulu
BST|WET|WEST:Europe/London
CET|CEST|MEZ|MESZ:Europe/Paris
EET|EEST:Europe/Athens
MSK:Europe/Moscow
IST:Asia/Kolkata
PKT:Asia/Karachi
ICT:Asia/Bangkok
WIB:Asia/Jakarta
SGT:Asia/Singapore
HKT:Asia/Hong_Kong
JST:Asia/Tokyo
KST:Asia/Seoul
AEST|AEDT:Australia/Sydney
AWST:Australia/Perth
NZST|NZDT:Pacific/Auckland
BRT:America/Sao_Paulo
ART:America/Argentina/Buenos_Aires
`;

export type Place = { name: string; zone: string };

export const foldName = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[.'’]/g, "").replace(/[\s_-]+/g, " ").trim();

let table: Map<string, Place> | null = null;
function build() {
  table = new Map();
  const add = (block: string, keepCase = false) => {
    for (const line of block.trim().split("\n")) {
      const i = line.lastIndexOf(":");
      const zone = line.slice(i + 1).trim();
      const names = line.slice(0, i).split("|").map((s) => s.trim()).filter(Boolean);
      for (const n of names) {
        const key = keepCase ? n.toLowerCase() : foldName(n);
        if (!table!.has(key)) table!.set(key, { name: n, zone });
      }
    }
  };
  add(CITIES);
  add(COUNTRIES);
  add(ABBREVIATIONS, true);
}

const validZone = (z: string) => {
  try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; }
};

export function findPlace(text: string): Place | null {
  if (!table) build();
  const raw = text.trim();
  if (!raw) return null;
  const hit = table!.get(foldName(raw)) ?? table!.get(raw.toLowerCase());
  if (hit) return validZone(hit.zone) ? hit : null;
  if (/^[A-Za-z]+\/[A-Za-z_\/-]+$/.test(raw) && validZone(raw)) return { name: raw.split("/").pop()!.replace(/_/g, " "), zone: raw };
  const m = /^(?:utc|gmt)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(raw);
  if (m) {
    const h = Number(m[2]), mi = Number(m[3] ?? 0);
    if (h > 14 || mi > 59) return null;
    // Intl takes "+05:30" style offsets as zones.
    const zone = `${m[1]}${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
    if (validZone(zone)) return { name: raw.toUpperCase().replace(/\s+/g, ""), zone };
  }
  return null;
}
