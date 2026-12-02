/* ═══════════════════════════════════════════════════════════════
   ENQOVA POS - Shared Invoice Print & Direct PDF Download Utility
   ═══════════════════════════════════════════════════════════════ */

(function (global) {
  let _cachedHeaderBanner = null;
  let _cachedNoImg = null;
  let _html2pdfLoadingPromise = null;

  function escapeInvHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function notifyToast(msg, type = 'info') {
    if (typeof global.showToast === 'function') {
      global.showToast(msg, type);
    } else {
      console.log(`[${type}] ${msg}`);
    }
  }

  async function ensureHtml2PdfLoaded() {
    if (typeof global.html2pdf === 'function') return true;
    if (_html2pdfLoadingPromise) return _html2pdfLoadingPromise;
    _html2pdfLoadingPromise = new Promise((resolve) => {
      const loadScript = (src, onFail) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve(typeof global.html2pdf === 'function');
        s.onerror = onFail;
        document.head.appendChild(s);
      };
      loadScript('/js/html2pdf.bundle.min.js', () => {
        loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js', () => resolve(false));
      });
    });
    return _html2pdfLoadingPromise;
  }

  async function fetchInvoicePrintData(id) {
    const token = localStorage.getItem('enqova_token');
    if (!token) {
      if (typeof global.logout === 'function') global.logout();
      else window.location.href = '/index.html';
      return null;
    }
    try {
      const res = await fetch(`/api/invoices/${id}/print`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) {
        if (typeof global.logout === 'function') global.logout();
        else window.location.href = '/index.html';
        return null;
      }
      const data = await res.json();
      if (!data?.success) {
        notifyToast(data?.message || 'Could not load invoice data', 'error');
        return null;
      }
      return data.data;
    } catch (err) {
      console.error('Invoice fetch error:', err);
      notifyToast('Network error while loading invoice', 'error');
      return null;
    }
  }

  async function imageUrlToSafeDataUrl(url, fallback = '') {
    if (!url) return fallback;
    if (url.startsWith('data:')) return url;
    try {
      const absUrl = url.startsWith('http')
        ? url
        : `${window.location.origin}${url.startsWith('/') ? url : '/' + url}`;
      const resp = await fetch(absUrl, { mode: 'cors' });
      if (!resp.ok) return fallback;
      const blob = await resp.blob();
      if (blob.type && blob.type.includes('svg')) {
        return await new Promise((resolve) => {
          const objUrl = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = 80;
              canvas.height = 80;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0, 80, 80);
              URL.revokeObjectURL(objUrl);
              resolve(canvas.toDataURL('image/png'));
            } catch {
              URL.revokeObjectURL(objUrl);
              resolve(fallback);
            }
          };
          img.onerror = () => {
            URL.revokeObjectURL(objUrl);
            resolve(fallback);
          };
          img.src = objUrl;
        });
      }
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result || fallback);
        reader.onerror = () => resolve(fallback);
        reader.readAsDataURL(blob);
      });
    } catch {
      return fallback;
    }
  }

  async function resolveInvoiceImages(inv) {
    if (!_cachedNoImg) {
      _cachedNoImg = await imageUrlToSafeDataUrl('/img/no-img.svg', '');
    }
    if (!_cachedHeaderBanner) {
      _cachedHeaderBanner = await imageUrlToSafeDataUrl('/img/INV%202.jpg', '/img/INV%202.jpg');
    }
    const itemImages = await Promise.all(
      (inv.items || []).map((i) =>
        imageUrlToSafeDataUrl(i.image_path || '/img/no-img.svg', _cachedNoImg)
      )
    );
    return {
      banner: _cachedHeaderBanner,
      noImg: _cachedNoImg,
      items: itemImages
    };
  }

  function buildInvoiceBodyInner(inv, resolvedImages) {
    const s = inv.settings || {};
    const isProformaPrint =
      inv.invoice_status === 'proforma' ||
      String(inv.invoice_number || '').startsWith('PRF');
    const isKoko = inv.payment_method === 'koko';

    const itemsHtml = (inv.items || []).map((i, idx) => {
      const imgSrc = (resolvedImages && resolvedImages.items && resolvedImages.items[idx]) || i.image_path || '/img/no-img.svg';
      const fallbackSrc = (resolvedImages && resolvedImages.noImg) || '/img/no-img.svg';
      const serialText = (i.serial_numbers || []).join(', ') || '-';
      return `
        <tr>
          <td style="padding:7px 8px;border-bottom:1px solid #eee;">
            <div style="display:flex;align-items:center;gap:10px;">
              ${imgSrc ? `<img src="${imgSrc}" onerror="this.onerror=null;this.src='${fallbackSrc}'" style="width:40px;height:40px;object-fit:contain;border-radius:4px;border:1px solid #eee;flex-shrink:0;">` : ''}
              <div>
                <div style="font-weight:bold;color:#000;">${escapeInvHtml(i.product_name)}${i.brand ? ' - ' + escapeInvHtml(i.brand) : ''} ${escapeInvHtml(i.model || '')}</div>
                ${i.description ? `<div style="font-size:11px;color:#666;margin-top:2px;">${escapeInvHtml(i.description)}</div>` : ''}
              </div>
            </div>
          </td>
          <td style="padding:7px 8px;font-family:monospace;font-size:11px;text-align:center;border-bottom:1px solid #eee;color:#000;">${escapeInvHtml(serialText)}</td>
          <td style="padding:7px 8px;text-align:center;border-bottom:1px solid #eee;color:#000;">${i.quantity}</td>
          <td style="padding:7px 8px;text-align:right;border-bottom:1px solid #eee;color:#000;">Rs.${Number(i.unit_price).toFixed(2)}</td>
          ${isKoko ? '' : `<td style="padding:7px 8px;text-align:right;border-bottom:1px solid #eee;color:#000;">${i.discount_amount > 0 ? 'Rs.' + Number(i.discount_amount).toFixed(2) : '-'}</td>`}
          <td style="padding:7px 8px;text-align:right;font-weight:bold;border-bottom:1px solid #eee;color:#000;">Rs.${Number(i.line_total).toFixed(2)}</td>
        </tr>
        ${i.warranty_months > 0 ? `<tr><td colspan="${isKoko ? 5 : 6}" style="padding:2px 8px;font-size:10px;color:#666;border-bottom:1px solid #eee;">⚙ Warranty: ${i.warranty_months} months | S/N: ${escapeInvHtml((i.serial_numbers || []).join(', ') || 'N/A')}</td></tr>` : ''}`;
    }).join('');

    const bannerSrc = (resolvedImages && resolvedImages.banner) || '/img/INV%202.jpg';

    return `
      <div class="enqova-inv-doc" style="font-family:Arial,sans-serif;font-size:13px;color:#000;background:#fff;width:100%;box-sizing:border-box;">
        <div class="hdr" style="text-align:center;border-bottom:none;padding-bottom:0;margin-bottom:14px;">
          <img src="${bannerSrc}" style="width:100%;max-height:220px;object-fit:contain;margin-bottom:8px;display:block;margin-left:auto;margin-right:auto;" alt="ENQOVA">
          ${isProformaPrint ? `<div style="font-size:24px;font-weight:800;color:#833471;text-align:center;margin-top:10px;letter-spacing:1px;text-transform:uppercase;">PROFORMA INVOICE</div>` : ''}
        </div>
        <div class="meta" style="display:flex;justify-content:space-between;gap:12px;margin-bottom:12px;">
          <div class="meta-box" style="background:#f5f5f5;border:1px solid #ddd;border-radius:6px;padding:8px 14px;font-size:12px;color:#000;line-height:1.5;">
            <b>${isProformaPrint ? 'Proforma No' : 'Invoice'}:</b> ${escapeInvHtml(inv.invoice_number)}<br>
            <b>Date:</b> ${escapeInvHtml(inv.invoice_date)}<br>
            <b>Branch:</b> ${escapeInvHtml(inv.branch_name || '-')}
          </div>
          <div class="meta-box" style="background:#f5f5f5;border:1px solid #ddd;border-radius:6px;padding:8px 14px;font-size:12px;color:#000;line-height:1.5;">
            <b>Cashier:</b> ${escapeInvHtml(inv.cashier_name || '-')}<br>
            <b>Payment:</b> ${isProformaPrint ? '-' : escapeInvHtml(inv.payment_method || '-')}${isProformaPrint ? '<br><b>Status:</b> PROFORMA' : (inv.payment_status && inv.payment_status.toLowerCase() === 'credit' ? '' : '<br><b>Status:</b> ' + escapeInvHtml((inv.payment_status || '').toUpperCase()))}
          </div>
        </div>
        ${inv.customer_name ? `<div style="border:1px solid #ddd;border-radius:6px;padding:8px 14px;font-size:12px;margin-bottom:12px;color:#000;"><b>Customer:</b> ${escapeInvHtml(inv.customer_name)} &nbsp;|&nbsp; <b>Phone:</b> ${escapeInvHtml(inv.customer_phone || '-')} &nbsp;|&nbsp; <b>NIC:</b> ${escapeInvHtml(inv.customer_nic || '-')}</div>` : ''}
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
          <thead>
            <tr>
              <th style="background:#003366;color:#fff;padding:8px;font-size:11px;text-align:left;">Product</th>
              <th style="background:#003366;color:#fff;padding:8px;font-size:11px;text-align:center;">Serial No(s)</th>
              <th style="background:#003366;color:#fff;padding:8px;font-size:11px;text-align:center;">Qty</th>
              <th style="background:#003366;color:#fff;padding:8px;font-size:11px;text-align:right;">Unit Price</th>
              ${isKoko ? '' : '<th style="background:#003366;color:#fff;padding:8px;font-size:11px;text-align:right;">Discount</th>'}
              <th style="background:#003366;color:#fff;padding:8px;font-size:11px;text-align:right;">Total</th>
            </tr>
          </thead>
          <tbody>${itemsHtml}</tbody>
        </table>
        <table class="totals" style="margin-left:auto;width:280px;border-collapse:collapse;margin-bottom:14px;">
          ${!isKoko && inv.discount_amount > 0 ? `<tr><td style="padding:5px 10px;font-size:12px;color:#000;">Discount</td><td style="padding:5px 10px;font-size:12px;text-align:right;color:#000;">Rs.${Number(inv.discount_amount).toFixed(2)}</td></tr>` : ''}
          ${isKoko && inv.koko_charge > 0 ? `<tr><td style="padding:5px 10px;font-size:12px;color:#000;">Promotional Discount Removal</td><td style="padding:5px 10px;font-size:12px;text-align:right;color:#000;">Rs.${Number(inv.koko_charge).toFixed(2)}</td></tr>` : ''}
          ${inv.vat_amount > 0 ? `<tr><td style="padding:5px 10px;font-size:12px;color:#000;">VAT (${inv.vat_rate}%)</td><td style="padding:5px 10px;font-size:12px;text-align:right;color:#000;">Rs.${Number(inv.vat_amount).toFixed(2)}</td></tr>` : ''}
          <tr style="background:#003366;color:#fff;font-weight:bold;font-size:15px;"><td style="padding:6px 10px;">GRAND TOTAL</td><td style="padding:6px 10px;text-align:right;">Rs.${Number(inv.total).toFixed(2)}</td></tr>
        </table>
        <div class="sig" style="display:flex;justify-content:space-between;margin-top:30px;page-break-inside:avoid;">
          <div style="border-top:1px solid #333;padding-top:4px;min-width:160px;text-align:center;font-size:12px;color:#000;">Customer Signature</div>
          <div style="border-top:1px solid #333;padding-top:4px;min-width:160px;text-align:center;font-size:12px;color:#000;">Authorized Signature</div>
        </div>
        <div class="terms-container" style="margin-top:22px;font-size:10px;line-height:1.4;border-top:1px solid #ccc;padding-top:10px;color:#000;page-break-inside:avoid;">
          <div style="font-weight:bold;margin-bottom:5px;text-decoration:underline;">TERMS AND CONDITIONS</div>
          <ol style="margin-left:15px;margin-bottom:10px;">
            <li>Ownership of goods remains with ENQOVA SMART LIFE until full payment is received.</li>
            <li>Installation and wiring charges may vary based on site conditions and distance.</li>
            <li>Late payments may be charged 18% annual interest.</li>
            <li>Returned cheques will incur additional bank charges.</li>
            <li>All disputes are subject to the jurisdiction of Colombo courts.</li>
            <li>Warranty claims require the original invoice and warranty sticker.</li>
            <li>No warranty will be given for chip burnt, physical damages, corroded, misuse, Negligence or improper operations, power Fluctuations, lightning strikes, Item loss or any other natural disasters sabotage or accidents.</li>
            <li>Warranty does not include onsite service. Onsite service will be charged for per visit basis.</li>
            <li>Repairs or replacements may take 14–30 working days.</li>
            <li>Goods sold are non-refundable and non-exchangeable.</li>
            <li>Warranty becomes void if repaired or modified by unauthorized persons.</li>
            <li>The terms and conditions of this Invoice shall be limited in this Document and no other representations, terms, conditions or provisions either written or otherwise shall be accepted as adding to or subtracting form these terms or conditions.</li>
            <li>Customers are responsible for account passwords and login details.</li>
          </ol>
          <div style="font-weight:bold;font-style:italic;border-top:1px solid #ccc;padding-top:8px;margin-top:5px;">
            I have clearly understood that the warranty is not valid due to the above instances &amp; terms and conditions. I have received the abovementioned Goods in good condition with all the accessories &amp; I agree to pay the amount in the Invoice value.
          </div>
        </div>
        <div class="footer" style="text-align:center;border-top:1px solid #ccc;margin-top:15px;padding-top:10px;font-size:11px;color:#666;">${escapeInvHtml(s.footer_text || 'Thank you for choosing ENQOVA!')}</div>
      </div>`;
  }

  function buildPrintableWindowHtml(inv, { autoPrint = true } = {}) {
    const origin = window.location.origin;
    const bodyHtml = buildInvoiceBodyInner(inv, null);
    const filename = `${inv.invoice_number || 'invoice'}.pdf`.replace(/[^a-zA-Z0-9._-]/g, '_');

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <base href="${origin}/">
  <title>Invoice ${escapeInvHtml(inv.invoice_number)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, sans-serif; font-size: 13px; padding: 20px; color: #000; background: #fff; }
    .toolbar { display: flex; gap: 10px; justify-content: flex-end; align-items: center; padding: 10px 14px; margin-bottom: 14px; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 8px; }
    .toolbar-btn { padding: 8px 16px; border: none; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .toolbar-btn.pdf { background: #059669; color: #fff; }
    .toolbar-btn.pdf:hover { background: #047857; }
    .toolbar-btn.print { background: #003366; color: #fff; }
    .toolbar-btn.print:hover { background: #002244; }
    .toolbar-btn:disabled { opacity: 0.6; cursor: wait; }
    @media print {
      .no-print { display: none !important; }
      @page { margin: 0; }
      body { padding: 10mm; }
    }
  </style>
  <script src="${origin}/js/html2pdf.bundle.min.js"><\/script>
</head>
<body>
  <div class="toolbar no-print">
    <span style="margin-right:auto;font-weight:700;color:#003366;">${escapeInvHtml(inv.invoice_number)}</span>
    <button class="toolbar-btn pdf" id="btnDownloadPdf" onclick="downloadThisPdf()">⬇ Download PDF</button>
    <button class="toolbar-btn print" onclick="window.print()">🖨 Print / Save PDF</button>
  </div>
  <div id="invoiceCaptureArea">${bodyHtml}</div>
  <script>
    function waitForImages() {
      const imgs = Array.from(document.querySelectorAll('img'));
      return Promise.all(imgs.map(img => {
        if (img.complete) return Promise.resolve();
        return new Promise(res => {
          const t = setTimeout(res, 2500);
          img.addEventListener('load', () => { clearTimeout(t); res(); }, { once: true });
          img.addEventListener('error', () => { clearTimeout(t); res(); }, { once: true });
        });
      }));
    }
    async function downloadThisPdf() {
      const btn = document.getElementById('btnDownloadPdf');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Generating PDF...'; }
      try {
        await waitForImages();
        if (typeof html2pdf === 'function') {
          const el = document.getElementById('invoiceCaptureArea');
          await html2pdf().set({
            margin: [6, 6, 8, 6],
            filename: '${filename}',
            image: { type: 'jpeg', quality: 0.96 },
            html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff', logging: false },
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
            pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
          }).from(el).save();
        } else if (window.opener && typeof window.opener.downloadInvoicePDF === 'function') {
          await window.opener.downloadInvoicePDF(${Number(inv.id)});
        } else {
          window.print();
        }
      } catch (e) {
        console.error(e);
        window.print();
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '⬇ Download PDF'; }
      }
    }
    ${autoPrint ? `window.addEventListener('load', async () => { await waitForImages(); setTimeout(() => { window.print(); }, 250); });` : ''}
  <\/script>
</body>
</html>`;
  }

  function printViaHiddenIframe(htmlContent) {
    const existing = document.getElementById('enqovaPrintIframe');
    if (existing) existing.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'enqovaPrintIframe';
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(htmlContent);
    doc.close();
  }

  async function printInvoiceSmart(id) {
    if (!id) {
      notifyToast('No invoice selected', 'warning');
      return;
    }
    // Open popup synchronously inside user click gesture so popup blockers don't block it
    let win = null;
    try {
      win = window.open('', '_blank', 'width=850,height=700');
    } catch {
      win = null;
    }
    if (win) {
      try {
        win.document.open();
        win.document.write('<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;padding:40px;text-align:center;color:#333;">⏳ Loading invoice...</body></html>');
        win.document.close();
      } catch {
        win = null;
      }
    }

    const inv = await fetchInvoicePrintData(id);
    if (!inv) {
      if (win && !win.closed) win.close();
      return;
    }

    const html = buildPrintableWindowHtml(inv, { autoPrint: true });
    if (win && !win.closed) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    } else {
      // Seamless fallback when popups are blocked
      printViaHiddenIframe(html);
    }
  }

  async function downloadInvoicePDF(id, btnEl) {
    if (!id) {
      notifyToast('No invoice found to download PDF', 'warning');
      return;
    }

    const origText = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '⏳ PDF...';
    }
    notifyToast('Generating Invoice PDF...', 'info', 2500);

    try {
      const [inv, libReady] = await Promise.all([
        fetchInvoicePrintData(id),
        ensureHtml2PdfLoaded()
      ]);
      if (!inv) return;

      if (!libReady || typeof global.html2pdf !== 'function') {
        notifyToast('PDF library unavailable — opening Print / Save as PDF instead', 'warning');
        await printInvoiceSmart(id);
        return;
      }

      const resolvedImages = await resolveInvoiceImages(inv);
      const container = document.createElement('div');
      container.style.cssText = 'width:740px;padding:10px;background:#ffffff;color:#000000;font-family:Arial,sans-serif;';
      container.innerHTML = buildInvoiceBodyInner(inv, resolvedImages);

      const safeFilename = `${inv.invoice_number || 'invoice-' + id}.pdf`.replace(/[^a-zA-Z0-9._-]/g, '_');

      await global.html2pdf()
        .set({
          margin: [6, 6, 8, 6],
          filename: safeFilename,
          image: { type: 'jpeg', quality: 0.96 },
          html2canvas: {
            scale: 2,
            useCORS: true,
            backgroundColor: '#ffffff',
            logging: false
          },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
          pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
        })
        .from(container)
        .save();

      notifyToast(`✅ ${safeFilename} downloaded!`, 'success');
    } catch (err) {
      console.error('Invoice PDF download error:', err);
      notifyToast('Direct PDF failed — opening Print / Save as PDF', 'warning');
      await printInvoiceSmart(id);
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origText;
      }
    }
  }

  global.downloadInvoicePDF = downloadInvoicePDF;
  global.printInvoiceSmart = printInvoiceSmart;
})(window);
