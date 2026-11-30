// Read one clipboard into the single form the paste chokepoint resolves. Pure: it takes
// what a clipboard offers — its type list, a `getData(type)` reader, and its files — and
// returns ONE of
//   { kind: 'file', file }   an image FILE on the clipboard
//   { kind: 'html', html }   the clipboard's HTML, when it offers it and there is no image file
//   { kind: 'text', text }   the clipboard's plain text, when it offers it and no HTML
//   null
// An image file wins over everything: a web image copy can carry a picture AND its address,
// and one paste makes one item. No item type is named here — what a form becomes is the
// registry's answer, asked by the chokepoint.
export function classify(types, getData, files) {
  const image = [...(files || [])].find((f) => f.type.startsWith('image/'));
  if (image) return { kind: 'file', file: image };
  if (types.includes('text/html')) {
    const html = getData('text/html');
    if (html) return { kind: 'html', html };
  }
  if (types.includes('text/plain')) {
    const text = getData('text/plain');
    if (text) return { kind: 'text', text };
  }
  return null;
}
