// Display names only: the full API location and observation grid stay unchanged.
const provinces: Record<string, { korean: string; english: string }> = {
  "경기도": { korean: "경기", english: "Gyeonggi" },
  "강원도": { korean: "강원", english: "Gangwon" },
  "강원특별자치도": { korean: "강원", english: "Gangwon" },
  "충청북도": { korean: "충북", english: "Chungbuk" },
  "충청남도": { korean: "충남", english: "Chungnam" },
  "전라북도": { korean: "전북", english: "Jeonbuk" },
  "전북특별자치도": { korean: "전북", english: "Jeonbuk" },
  "전라남도": { korean: "전남", english: "Jeonnam" },
  "경상북도": { korean: "경북", english: "Gyeongbuk" },
  "경상남도": { korean: "경남", english: "Gyeongnam" },
  "제주도": { korean: "제주", english: "Jeju" },
  "제주특별자치도": { korean: "제주", english: "Jeju" },
};

// City/county names use these syllable spellings; keep conventional exceptions.
// Romanization reference: https://www.korean.go.kr/front_eng/roman/roman_01.do
const conventional: Record<string, string> = { "서울": "Seoul", "강릉": "Gangneung", "울릉": "Ulleung" };
const initials = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const vowels = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const finals = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "p", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];

function romanizeCity(name: string): string {
  if (conventional[name]) return conventional[name];
  const romanized = Array.from(name, character => {
    const syllable = character.codePointAt(0)! - 0xac00;
    if (syllable < 0 || syllable >= 11172) return character;
    return initials[Math.floor(syllable / 588)] + vowels[Math.floor(syllable / 28) % 21] + finals[syllable % 28];
  }).join("");
  return romanized.charAt(0).toUpperCase() + romanized.slice(1);
}

export function landingCity(location: string): { korean: string; english: string } {
  const [province = "", municipality] = location.trim().split(/\s+/);
  // Metropolitan cities include their districts; e.g. Seoul's Mapo-gu is Seoul.
  const metropolitan = province.match(/^(.+?)(?:특별자치시|특별시|광역시|시)$/);
  if (metropolitan) {
    const korean = metropolitan[1];
    return { korean, english: romanizeCity(korean) };
  }
  // KMA may combine a city and district: "수원시장안구" means Suwon.
  const city = municipality?.match(/^(.+?)(?:시|군)(?:[가-힣]+구)?$/);
  if (city) {
    const korean = city[1];
    return { korean, english: romanizeCity(korean) };
  }
  // An entire province has no selected city. Keep its broad regional name.
  return provinces[province] ?? { korean: province, english: romanizeCity(province) };
}
