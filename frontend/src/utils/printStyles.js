import { useReactToPrint } from 'react-to-print';

export const A4_PRINT_PAGE_STYLE = `
  @page {
    size: A4 portrait;
    margin: 12mm 10mm 12mm 14mm !important;
  }
  @media print {
    html, body {
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      color-adjust: exact !important;
      margin: 0 !important;
      padding: 0 !important;
      background-color: #ffffff !important;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    }
    .print-sheet-container,
    .bill-print-container {
      width: 100% !important;
      max-width: 100% !important;
      box-sizing: border-box !important;
      padding: 0 !important;
      margin: 0 !important;
      box-shadow: none !important;
      border: none !important;
    }
    input::placeholder,
    textarea::placeholder {
      color: transparent !important;
      opacity: 0 !important;
    }
    input,
    textarea {
      border: none !important;
      outline: none !important;
      background: transparent !important;
      box-shadow: none !important;
      appearance: none !important;
      -moz-appearance: none !important;
      -webkit-appearance: none !important;
    }
    table { page-break-inside: auto; }
    tr { page-break-inside: avoid; page-break-after: auto; }
    thead { display: table-header-group; }
    tfoot { display: table-footer-group; }
  }
`;

/**
 * Wrapper around useReactToPrint that inlines all accessible CSS rules
 * directly into the print iframe so Firefox (which blocks <link crossorigin>
 * inside about:srcdoc iframes) renders Tailwind v4 & A4 print styles cleanly.
 */
export function useA4Print({ contentRef, documentTitle, pageStyle } = {}) {
  return useReactToPrint({
    contentRef,
    documentTitle,
    pageStyle: pageStyle || A4_PRINT_PAGE_STYLE,
    print: async (iframe) => {
      const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
      if (iframeDoc && iframeDoc.head) {
        const inlinedCssParts = [];
        const inlinedHrefs = new Set();

        for (const sheet of Array.from(document.styleSheets)) {
          try {
            const rules = sheet.cssRules;
            if (!rules) continue;
            const cssText = Array.from(rules)
              .map((r) => r.cssText)
              .join('\n');
            if (cssText) {
              inlinedCssParts.push(cssText);
              if (sheet.href) inlinedHrefs.add(sheet.href);
            }
          } catch {
            // Cross-origin stylesheet without CORS headers; keep its <link>
          }
        }

        if (inlinedCssParts.length > 0) {
          iframeDoc
            .querySelectorAll('style[id^="react-to-print-"]')
            .forEach((el) => el.remove());

          iframeDoc
            .querySelectorAll('link[rel~="stylesheet"], link[as="style"]')
            .forEach((linkEl) => {
              const resolvedHref = linkEl.href;
              if (resolvedHref && inlinedHrefs.has(resolvedHref)) {
                linkEl.remove();
              } else {
                linkEl.removeAttribute('crossorigin');
              }
            });

          const styleEl = iframeDoc.createElement('style');
          styleEl.id = 'jfc-inlined-print-styles';
          styleEl.textContent = inlinedCssParts.join('\n');
          iframeDoc.head.insertBefore(styleEl, iframeDoc.head.firstChild);
        }
      }

      // Let Firefox/Safari finish CSSOM & layout calculation before printing
      await new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve, 150))
        )
      );

      const win = iframe.contentWindow;
      if (!win) return;

      const origParentTitle = document.title;
      const origIframeTitle = iframeDoc ? iframeDoc.title : '';
      const resolvedTitle =
        typeof documentTitle === 'function' ? documentTitle() : documentTitle;

      if (resolvedTitle) {
        document.title = resolvedTitle;
        if (iframeDoc) iframeDoc.title = resolvedTitle;
      }

      win.focus();
      win.print();

      await new Promise((resolve) => setTimeout(resolve, 250));

      if (resolvedTitle) {
        document.title = origParentTitle;
        if (iframeDoc) iframeDoc.title = origIframeTitle;
      }
    },
  });
}
