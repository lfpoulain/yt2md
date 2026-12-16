/** How far a comments collection is, read from its output ("[29/405] id : …"). */
export function commentsProgress(lines: string[]): { done: number; total: number } | null {
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = /^\[(\d+)\/(\d+)\]/.exec(lines[index]);
    if (match) return { done: Number(match[1]), total: Number(match[2]) };
  }
  return null;
}
