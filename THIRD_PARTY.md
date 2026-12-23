# Third-party components

Bundled into the page or the binary:

| Component | Version | License | Used for |
|---|---|---|---|
| [Monaco Editor](https://github.com/microsoft/monaco-editor) | 0.58 | MIT | Code editor |
| [@vscode/vscode-languagedetection](https://github.com/microsoft/vscode-languagedetection) (incl. its model) | 1.0.23 | MIT | Detecting a snippet's language |
| [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) | 0.20.8 | MIT | Syntax checks |
| [tree-sitter-wasms](https://github.com/Gregoor/tree-sitter-wasms) | 0.1.13 | Unlicense (package); grammars MIT | Prebuilt grammars |
| [marked](https://github.com/markedjs/marked) | 18 | MIT | Markdown preview |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5 | MPL-2.0 or Apache-2.0 | Sanitising Markdown output |
| [js-yaml](https://github.com/nodeca/js-yaml) | 5 | MIT | YAML plugins and checks |
| [Geist / Geist Mono](https://github.com/vercel/geist-font) | | SIL OFL 1.1 (`web/src/fonts/OFL-Geist.txt`) | Fonts |
| [PDF.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | 6.5 | Apache-2.0 | PDF previews (loaded only when a PDF is opened) |
| PDF.js data files under `/pdfjs/`: JBIG2 and OpenJPEG decoders, qcms | | BSD-3-Clause (PDFium), BSD-2-Clause, MIT; licence files alongside | Images and colour profiles inside PDFs |
| PDF.js standard fonts: Foxit, Liberation Sans | | BSD-3-Clause (PDFium); SIL OFL 1.1; licence files alongside | PDFs that use the 14 standard fonts without embedding them |
| PDF.js CMaps (Adobe), ICC profile | | BSD-3-Clause; licence files alongside | Chinese, Japanese and Korean text in PDFs |
| [modernc.org/sqlite](https://gitlab.com/cznic/sqlite) | 1.64 | BSD-3-Clause | Database (pure Go) |

The design tokens follow the author's own app standard (Sightline).
