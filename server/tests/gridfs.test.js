const { fileName } = require('../src/gridfs');

// Issue #27: the TMP-09 helpers now live in src/gridfs.js and are shared by documents, evidence and shared files.
const req = (header) => ({ get: (h) => (h === 'X-File-Name' ? header : undefined) });

describe('fileName', () => {
  test('decodes the URI-encoded name', () => {
    expect(fileName(req(encodeURIComponent('Report – v2 é.pdf')))).toBe('Report – v2 é.pdf');
  });

  test('strips folder paths and control characters', () => {
    expect(fileName(req(encodeURIComponent('C:\\Users\\me\\notes\u0007.txt')))).toBe('notes.txt');
    expect(fileName(req(encodeURIComponent('../../etc/passwd')))).toBe('passwd');
  });

  test('200 characters is accepted', () => {
    const name = `${'x'.repeat(196)}.txt`;
    expect(fileName(req(name))).toBe(name);
  });

  test.each([
    ['missing', undefined],
    ['empty', ''],
    ['only a folder path', encodeURIComponent('folder/')],
    ['only control characters', encodeURIComponent('\u0001\u0002')],
    ['over 200 characters', `${'x'.repeat(197)}.txt`],
    ['bad URI encoding', '%E0%A4%A'],
  ])('%s returns null', (_, header) => {
    expect(fileName(req(header))).toBeNull();
  });
});
