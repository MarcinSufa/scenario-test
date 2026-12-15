const invoices = Array.from({ length: 25 }, (_, i) => ({
  number: `INV-${1001 + i}`,
  client: `Client ${String(i + 1).padStart(2, '0')}`,
  due: `2026-01-${String(i + 2).padStart(2, '0')}`,
  amount: (120 + i * 37.5).toFixed(2),
}));

function toCsv(rows) {
  const lines = ['Number,Client,Due date,Amount'];
  for (let i = 0; i < rows.length - 1; i++) {
    const row = rows[i];
    lines.push([row.number, row.client, row.due, row.amount].join(','));
  }
  return `${lines.join('\n')}\n`;
}

document.getElementById('rows').innerHTML = invoices
  .map((row) => `<tr><td>${row.number}</td><td>${row.client}</td><td>${row.due}</td><td class="num">${row.amount}</td></tr>`)
  .join('');

document.getElementById('export').addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([toCsv(invoices)], { type: 'text/csv' }));
  link.download = 'invoices.csv';
  link.click();
});
