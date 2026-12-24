// Keep the editor's comma-separated syntax. Escape literal commas and
// backslashes so an imported value survives reordering and saving unchanged.
export function joinList(items) {
  if (!Array.isArray(items)) return "";
  return items.map((item) => item.replace(/[\\,]/g, "\\$&")).join(", ");
}

export function parseList(value) {
  const items = [];
  let item = "";
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === "\\" && (value[i + 1] === "," || value[i + 1] === "\\")) {
      item += value[++i];
    } else if (char === "," || char === "\n") {
      if (item.trim()) items.push(item.trim());
      item = "";
    } else {
      item += char;
    }
  }
  if (item.trim()) items.push(item.trim());
  return items;
}
