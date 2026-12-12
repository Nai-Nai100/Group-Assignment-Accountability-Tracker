const fs = require('fs');
const path = require('path');

// Issue #33 (RC-08): course documents are used for nothing except objective extraction. Only the documents
// routes (upload, list, member download, delete) and extraction may touch them. Who may call those routes is
// tested in documents.test.js and authz-isolation.test.js. A new reader fails here until it is reviewed.
const SRC = path.join(__dirname, '..', 'src');
const files = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const using = (pattern) =>
  files(SRC)
    .filter((f) => pattern.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(SRC, f).replace(/\\/g, '/'))
    .sort();

test('only the documents routes and extraction use course documents', () => {
  expect(using(/CourseDocument\b|courseDocuments/)).toEqual(['documents.js', 'models/CourseDocument.js', 'objectives.js']);
});

test("a document's contents are read only for extraction", () => {
  expect(using(/\.readBytes\(/)).toEqual(['objectives.js']);
  // Every readBytes call in objectives.js is inside the POST /extract handler (up to the next route).
  const source = fs.readFileSync(path.join(SRC, 'objectives.js'), 'utf8');
  const start = source.indexOf("router.post('/extract'");
  const end = source.indexOf('router.', start + 1);
  const count = (text) => (text.match(/\.readBytes\(/g) || []).length;
  expect(start).toBeGreaterThan(-1);
  expect(count(source.slice(start, end))).toBe(count(source));
});
