export function aliasKey(name) {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/['.-]/g, "")
    .replace(/y/g, "i")
    .replace(/(\p{L})\1+/gu, "$1");
}
