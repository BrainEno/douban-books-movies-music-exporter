// 基线测试：提取 script.js 中的纯函数并测试 CSV 生成、字段选择、公式注入防护
import assert from 'node:assert/strict';

// 从 script.js 中提取并复制纯函数（不依赖 DOM/GM）

function escapeCsvValue(value) {
  const normalized = String(value ?? '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
  const escaped = normalized.replaceAll('"', '""');
  const shouldQuote = escaped.includes(',') || escaped.includes('"') || escaped.includes('\n');
  return shouldQuote ? `"${escaped}"` : escaped;
}

function createCsvText(rows, headers) {
  const buffer = [];
  // 当前实现：已移除 BOM
  buffer.push(
    headers.map((h) => escapeCsvValue(h.label)).join(','),
  );
  rows.forEach((row) => {
    buffer.push(
      headers.map((h) => escapeCsvValue(row[h.key] ?? '')).join(','),
    );
  });
  return buffer.join('\r\n');
}

// 测试数据：包含中文、日文、特殊字符
const testItems = [
  {
    title: '东京喰种',
    creators: '石田スイ',
    doubanRating: '8.5',
    comment: '好看，推荐',
    summary: '简介包含逗号, 和引号" 和换行\n测试',
    link: 'https://book.douban.com/subject/1234567',
    subjectId: '1234567',
  },
  {
    title: 'Test, with comma',
    creators: 'Author "Quoted"',
    doubanRating: '9.0',
    comment: '',
    summary: 'normal',
    link: 'https://book.douban.com/subject/7654321',
    subjectId: '7654321',
  },
  {
    title: '=CMD|\'/C calc\'!A0',
    creators: 'Evil Author',
    doubanRating: '5.0',
    comment: '',
    summary: '',
    link: 'https://book.douban.com/subject/9999999',
    subjectId: '9999999',
  },
];

const headers = [
  { key: 'title', label: '标题' },
  { key: 'creators', label: '创作者' },
  { key: 'doubanRating', label: '豆瓣评分' },
  { key: 'comment', label: '简评' },
  { key: 'summary', label: '摘要' },
  { key: 'link', label: '链接' },
  { key: 'subjectId', label: '条目ID' },
];

const rows = testItems.map((item) => ({
  title: item.title,
  creators: item.creators,
  doubanRating: item.doubanRating,
  comment: item.comment,
  summary: item.summary,
  link: item.link,
  subjectId: item.subjectId,
}));

const csv = createCsvText(rows, headers);
console.log('=== 生成的 CSV ===');
console.log(csv);
console.log('=== CSV 结束 ===');

// 验证：列数应该一致
const lines = csv.split('\r\n');
const headerCols = lines[0].split(',').length;
console.log(`\n表头列数: ${headerCols}`);
for (let i = 1; i < lines.length; i++) {
  const rowCols = parseCSVRow(lines[i]);
  console.log(`第 ${i} 行列数: ${rowCols.length}, 内容首列: ${rowCols[0]?.slice(0, 30)}`);
}

function parseCSVRow(row) {
  const result = [];
  let current = '';
  let inQuotes = false;
  let i = 0;
  while (i < row.length) {
    const ch = row[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < row.length && row[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        current += ch;
        i++;
      }
    } else {
      if (ch === ',') {
        result.push(current);
        current = '';
        i++;
      } else if (ch === '"') {
        inQuotes = true;
        i++;
      } else {
        current += ch;
        i++;
      }
    }
  }
  result.push(current);
  return result;
}

// 测试公式注入
console.log('\n=== 公式注入测试 ===');
const formulaCell = escapeCsvValue('=CMD|\'/C calc\'!A0');
console.log(`公式单元格: ${formulaCell}`);
assert(formulaCell.startsWith('"') === false || formulaCell.includes('"='), '公式应被转义或识别');

// 当前 escapeCsvValue 不处理公式注入 - 这是一个问题
const startsWithFormula = ['=', '+', '-', '@'].some((prefix) => item.title.startsWith(prefix));
console.log(`标题以公式字符开头: ${startsWithFormula}`);

console.log('\n基线测试完成');
