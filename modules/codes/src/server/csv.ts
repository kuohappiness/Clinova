/** 檔案本身有問題：整批不匯入。訊息給操作的人看。 */
export class FileProblem extends Error {
  override name = 'FileProblem';
}

/** UTF-8、逗號分隔、需要時加雙引號的檔。寫法有一點不對就整份不收：寧可停下來，也不猜。 */
export function parseCsv(bytes: Uint8Array): string[][] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new FileProblem('編碼不是 UTF-8，或檔案壞了');
  }
  const records: string[][] = [];
  let record: string[] = [];
  let at = 0;
  while (at < text.length) {
    let field: string;
    if (text[at] === '"') {
      let end = at + 1;
      for (;;) {
        end = text.indexOf('"', end);
        if (end < 0) throw new FileProblem(`第 ${records.length + 1} 列的引號沒有結束，檔案可能不完整`);
        if (text[end + 1] !== '"') break;
        end += 2;
      }
      field = text.slice(at + 1, end).replaceAll('""', '"');
      at = end + 1;
    } else {
      const start = at;
      while (at < text.length && text[at] !== ',' && text[at] !== '\n' && text[at] !== '\r') at += 1;
      field = text.slice(start, at);
      if (field.includes('"')) throw new FileProblem(`第 ${records.length + 1} 列的引號位置不對`);
    }
    record.push(field);
    if (text[at] === ',') {
      at += 1;
      // 最後一欄是空的，後面又剛好沒有了：留給下面的「不完整」。
      continue;
    }
    if (text[at] === '\r' && text[at + 1] === '\n') at += 1;
    if (at >= text.length) throw new FileProblem('最後一列沒有換行，檔案可能不完整');
    if (text[at] !== '\n') throw new FileProblem(`第 ${records.length + 1} 列的引號或換行位置不對`);
    at += 1;
    records.push(record);
    record = [];
  }
  if (record.length) throw new FileProblem('最後一列沒有換行，檔案可能不完整');
  return records;
}
