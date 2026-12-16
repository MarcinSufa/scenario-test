const KEPT = 30;

const momentOf = (created) => (typeof created === 'string' && created ? Date.parse(created) : NaN);

export function commentSections(comments, total = comments.length) {
  const dated = comments.every(({ created }) => !Number.isNaN(momentOf(created)));
  const ordered = dated ? [...comments].sort((a, b) => momentOf(a.created) - momentOf(b.created)) : comments;
  const all = Math.max(total, ordered.length);
  const sections = ordered.map(({ author, created, body }, index) => ({
    label: `Comment ${index + 1}${Number.isNaN(momentOf(created)) ? '' : ` (${created.slice(0, 10)})`}`,
    author: author ?? '',
    text: body ?? '',
  })).slice(-KEPT);
  const heading = sections.length < all
    ? `Comments (last ${sections.length} of ${all}, oldest first, ${all - sections.length} not read):`
    : `Comments (${sections.length}, oldest first):`;
  return { heading, sections };
}

export function formatComments(comments, total) {
  if (!comments.length) return '';
  const { heading, sections } = commentSections(comments, total);
  return [heading, ...sections.map(({ label, author, text }) => `${label}${author ? `, ${author}` : ''}: ${text}`)].join('\n\n');
}
