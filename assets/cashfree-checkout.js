/**
 * Motion By DK — Native Multi-Currency Cashfree Checkout Modal & SDK v3 Integration
 * Production-hardened: Authoritative backend pricing, server-only coupon validation,
 * strict environment separation, and full Cashfree payment state handling.
 */

(function () {
  'use strict';

  function resolveApiBase() {
    if (typeof window !== 'undefined' && window.MOTIONBYDK_API_BASE) {
      return window.MOTIONBYDK_API_BASE;
    }
    if (typeof window !== 'undefined' && window.MOTIONBYDK_CONFIG && window.MOTIONBYDK_CONFIG.apiBase) {
      return window.MOTIONBYDK_CONFIG.apiBase;
    }
    var host = (typeof window !== 'undefined' && window.location && window.location.hostname)
      ? window.location.hostname.toLowerCase()
      : '';
    if (host === 'www.motionbydk.in' || host === 'motionbydk.in') {
      return 'https://motionbydk-api.motionbydk-api.workers.dev';
    }
    return 'https://motionbydk-api-staging.motionbydk-api.workers.dev';
  }

  var API_BASE = resolveApiBase();
  if (typeof window !== 'undefined') {
    window.MDK_API_BASE = API_BASE;
  }

  var activeProductId = 'ae-workflow-pro';
  var activeProductData = null;
  var priceVerified = false;
  var isLoadingPrice = false;
  var appliedCoupon = '';
  var appliedCouponData = null;
  var pendingUrlCoupon = '';
  var isSubmitting = false;
  var isValidatingCoupon = false;
  var cashfreeSdkFailed = false;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Strict environment-preserving API fetch (never cross-calls production from staging)
  async function apiFetch(endpoint, options) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timeoutId = controller ? setTimeout(function () { controller.abort(); }, 15000) : null;
    try {
      var fetchOpts = Object.assign({}, options || {});
      if (controller) fetchOpts.signal = controller.signal;
      return await fetch(API_BASE + endpoint, fetchOpts);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  // Active Currency Helper
  function getActiveCurrency() {
    if (typeof window !== 'undefined' && (window.currentCurrency === 'INR' || window.currentCurrency === 'USD')) {
      return window.currentCurrency;
    }
    try {
      var saved = localStorage.getItem('mdk_currency');
      if (saved === 'USD' || saved === 'INR') return saved;
    } catch (e) {}
    return 'INR';
  }

  // Check if an offer window is currently active
  function isOfferWindowActive(prod) {
    if (!prod) return false;
    var now = Date.now();
    if (prod.offer_start_date) {
      var st = new Date(prod.offer_start_date).getTime();
      if (!isNaN(st) && now < st) return false;
    }
    if (prod.offer_end_date) {
      var en = new Date(prod.offer_end_date).getTime();
      if (!isNaN(en) && now > en) return false;
    }
    return true;
  }

  // Load Cashfree JS SDK v3 with proper error & timeout handling
  function loadCashfreeSDK(callback) {
    if (typeof window.Cashfree === 'function') {
      cashfreeSdkFailed = false;
      if (callback) callback(true);
      return;
    }

    var settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      cashfreeSdkFailed = !ok;
      if (callback) callback(ok);
    }

    var existing = document.querySelector('script[src*="cashfree.com/js/v3/cashfree.js"]');
    if (existing) {
      if (existing.getAttribute('data-cf-failed') === '1') {
        existing.parentNode && existing.parentNode.removeChild(existing);
      } else {
        existing.addEventListener('load', function () { finish(typeof window.Cashfree === 'function'); });
        existing.addEventListener('error', function () { finish(false); });
        setTimeout(function () { finish(typeof window.Cashfree === 'function'); }, 10000);
        return;
      }
    }

    var script = document.createElement('script');
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.async = true;
    script.onload = function () {
      finish(typeof window.Cashfree === 'function');
    };
    script.onerror = function () {
      script.setAttribute('data-cf-failed', '1');
      finish(false);
    };
    document.head.appendChild(script);
    setTimeout(function () { finish(typeof window.Cashfree === 'function'); }, 10000);
  }

  function showInlineNotice(html, variant) {
    var errEl = document.getElementById('cfCheckoutError');
    if (!errEl) return;
    if (variant === 'warning') {
      errEl.className = 'p-3.5 rounded-xl bg-amber-950/70 border border-amber-500/40 text-amber-200 text-xs leading-relaxed space-y-2';
    } else if (variant === 'info') {
      errEl.className = 'p-3.5 rounded-xl bg-sky-950/70 border border-sky-500/40 text-sky-200 text-xs leading-relaxed space-y-2';
    } else {
      errEl.className = 'p-3.5 rounded-xl bg-red-950/70 border border-red-500/50 text-red-200 text-xs leading-relaxed space-y-2';
    }
    errEl.innerHTML = html;
    errEl.classList.remove('hidden');
  }

  function hideInlineNotice() {
    var errEl = document.getElementById('cfCheckoutError');
    if (errEl) errEl.classList.add('hidden');
  }

  // Inject Modal HTML into the DOM
  function injectModalHTML() {
    if (document.getElementById('cashfreeCheckoutModal')) return;

    var modalHtml = `
    <div id="cashfreeCheckoutModal" role="dialog" aria-modal="true" aria-labelledby="cfModalHeading" class="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md opacity-0 pointer-events-none transition-all duration-300">
        <div class="relative w-full max-w-lg bg-[#131822] border border-white/10 rounded-2xl shadow-2xl p-5 sm:p-8 max-h-[92vh] overflow-y-auto transform scale-95 transition-all duration-300">
            <!-- Close Button -->
            <button type="button" onclick="window.closeCashfreeModal()" class="absolute top-3 right-3 sm:top-4 sm:right-4 text-gray-400 hover:text-white p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg hover:bg-white/10 transition-colors cursor-pointer" aria-label="Close modal">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
            </button>

            <!-- Modal Header -->
            <div class="flex items-center gap-3 mb-5 pr-8">
                <div class="w-10 h-10 rounded-xl bg-[#00F0FF]/15 border border-[#00F0FF]/40 flex items-center justify-center text-[#00F0FF] font-black text-sm flex-shrink-0">
                    <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path></svg>
                </div>
                <div>
                    <h3 id="cfModalHeading" class="font-heading font-black text-lg sm:text-xl text-white tracking-tight">Instant Secure Checkout</h3>
                    <p class="text-[11px] text-gray-400">Powered by Cashfree Payments &bull; 256-Bit SSL Encrypted</p>
                </div>
            </div>

            <!-- Product Card -->
            <div class="p-4 rounded-xl bg-[#0a0d14] border border-white/10 mb-4 space-y-3">
                <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0">
                        <div id="cfModalLicenseBadge" class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#00F0FF]/10 text-[#00F0FF] text-[10px] font-bold uppercase tracking-wider mb-1">
                            Verifying product...
                        </div>
                        <h4 id="cfModalProductName" class="text-sm font-bold text-white break-words">Loading product...</h4>
                        <span id="cfModalProductDesc" class="text-[11px] text-gray-400 block"></span>
                    </div>
                    <div class="text-right flex-shrink-0">
                        <span id="cfModalProductPrice" class="text-xl font-black text-[#00F0FF] font-heading block">--</span>
                        <span id="cfModalOriginalPrice" class="hidden text-[10px] text-gray-500 line-through block"></span>
                        <span id="cfModalDiscountPct" class="hidden text-[10px] text-emerald-400 font-bold block"></span>
                    </div>
                </div>

                <!-- Price Load Failure Retry -->
                <div id="cfPriceRetryBar" class="hidden pt-2 border-t border-white/5 flex items-center justify-between gap-2 text-xs text-rose-300">
                    <span>Could not verify latest pricing from server.</span>
                    <button type="button" onclick="window.retryLoadCheckoutProduct()" class="px-3 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-bold cursor-pointer">Retry</button>
                </div>

                <!-- Currency Switcher Row inside Modal -->
                <div class="flex items-center justify-between pt-2 border-t border-white/5 text-xs">
                    <span class="text-gray-400">Billing Currency:</span>
                    <div class="inline-flex rounded-lg bg-[#131822] p-0.5 border border-white/10">
                        <button type="button" id="cfModalCurrInr" onclick="window.setModalCurrency('INR')" class="px-2.5 py-1.5 rounded text-xs font-bold transition-all text-[#00F0FF] bg-[#00F0FF]/10 cursor-pointer">₹ INR</button>
                        <button type="button" id="cfModalCurrUsd" onclick="window.setModalCurrency('USD')" class="px-2.5 py-1.5 rounded text-xs font-bold transition-all text-gray-400 hover:text-white cursor-pointer">$ USD</button>
                    </div>
                </div>

                <!-- Coupon Row -->
                <div id="cfModalCouponRow" class="pt-2 border-t border-white/5 space-y-1.5">
                    <div class="flex items-center gap-2">
                        <input type="text" id="cfModalCouponInput" name="cfModalCouponInput" aria-label="Coupon code" placeholder="Enter coupon code" class="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#131822] border border-white/15 text-white text-xs font-mono uppercase focus:border-[#00F0FF] focus:outline-none">
                        <button type="button" id="cfModalCouponApplyBtn" onclick="window.applyModalCoupon()" class="px-3.5 py-2 min-h-[36px] rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all cursor-pointer" aria-label="Apply coupon">Apply</button>
                    </div>
                    <div id="cfModalCouponMsg" class="hidden text-[11px]"></div>
                </div>
            </div>

            <!-- Customer Details Form -->
            <form id="cashfreeCheckoutForm" onsubmit="window.handleCashfreeSubmit(event)" class="space-y-3.5">
                <div>
                    <label for="cfCustomerName" class="block text-xs font-semibold text-gray-300 mb-1">Your Full Name:</label>
                    <input type="text" id="cfCustomerName" name="cfCustomerName" autocomplete="name" aria-label="Your Full Name" required placeholder="e.g. Dhananjay Kumar" class="w-full px-3.5 py-2.5 rounded-xl bg-[#0a0d14] border border-white/15 text-white text-sm focus:border-[#00F0FF] focus:outline-none">
                </div>

                <div>
                    <label for="cfCustomerEmail" class="block text-xs font-semibold text-gray-300 mb-1">Email Address (For Key &amp; Download Delivery):</label>
                    <input type="email" id="cfCustomerEmail" name="cfCustomerEmail" autocomplete="email" aria-label="Email Address" required placeholder="e.g. editor@gmail.com" class="w-full px-3.5 py-2.5 rounded-xl bg-[#0a0d14] border border-white/15 text-white text-sm focus:border-[#00F0FF] focus:outline-none">
                    <span id="cfEmailHint" class="block text-[10px] text-gray-400 mt-1">Your download link and receipt will be sent to this email.</span>
                </div>

                <div>
                    <label for="cfCustomerPhone" class="block text-xs font-semibold text-gray-300 mb-1">Mobile Number (For order confirmation):</label>
                    <div class="flex items-center gap-2">
                        <span id="cfPhonePrefix" class="px-3 py-2.5 rounded-xl bg-[#0a0d14] border border-white/15 text-gray-400 text-sm font-mono">+91</span>
                        <input type="tel" id="cfCustomerPhone" name="cfCustomerPhone" autocomplete="tel" inputmode="tel" aria-label="Mobile Number" required maxlength="15" placeholder="9876543210" class="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-[#0a0d14] border border-white/15 text-white text-sm font-mono focus:border-[#00F0FF] focus:outline-none">
                    </div>
                </div>

                <!-- Error / Gateway Fallback Display -->
                <div id="cfCheckoutError" class="hidden p-3.5 rounded-xl bg-red-950/70 border border-red-500/50 text-red-200 text-xs leading-relaxed space-y-2"></div>

                <!-- Submit Button -->
                <button type="submit" id="cfSubmitBtn" class="w-full py-3.5 px-4 min-h-[48px] rounded-xl bg-[#00F0FF] hover:bg-[#33F3FF] text-black font-heading font-extrabold text-sm transition-all flex items-center justify-center gap-2 shadow-lg shadow-[#00F0FF]/20 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed mt-2">
                    <svg class="w-4 h-4 fill-black" viewBox="0 0 24 24"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"></path></svg>
                    <span id="cfSubmitBtnLabel">Loading price...</span>
                </button>

                <!-- Supported Payment Rails -->
                <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-2 text-[10px] text-gray-400">
                    <span class="flex items-center gap-1"><span class="text-emerald-400">&#10003;</span> UPI (GPay, PhonePe, Paytm, QR)</span>
                    <span class="flex items-center gap-1"><span class="text-emerald-400">&#10003;</span> Cards (Visa, Mastercard, RuPay)</span>
                    <span class="flex items-center gap-1"><span class="text-emerald-400">&#10003;</span> NetBanking</span>
                </div>
            </form>
        </div>
    </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);

    var modalEl = document.getElementById('cashfreeCheckoutModal');
    if (modalEl) {
      modalEl.addEventListener('click', function (e) {
        if (e.target === modalEl) window.closeCashfreeModal();
      });
    }
  }

  function formatMoney(amount, currency) {
    var isUsd = currency === 'USD';
    var num = Number(amount || 0);
    return (isUsd ? '$' : '₹') + (isUsd ? num.toFixed(2) : (num % 1 === 0 ? num.toFixed(0) : num.toFixed(2)));
  }

  // Authoritative price computation from backend product + server-verified coupon only
  function getComputedPrice() {
    var curr = getActiveCurrency();
    var isUsd = curr === 'USD';

    if (!activeProductData || !priceVerified) {
      return {
        currency: curr,
        ready: false,
        symbol: isUsd ? '$' : '₹',
        basePrice: null,
        origPrice: null,
        discountPct: 0,
        discount: 0,
        finalPrice: null,
        formattedFinal: '--',
        formattedOrig: '',
        formattedInrBase: '',
      };
    }

    var baseInr = (activeProductData.price_inr !== undefined && activeProductData.price_inr !== null)
      ? Number(activeProductData.price_inr) / 100
      : 0;
    var baseUsd = (activeProductData.price_usd !== undefined && activeProductData.price_usd !== null)
      ? Number(activeProductData.price_usd)
      : 0;
    var offerActive = isOfferWindowActive(activeProductData);

    var sellingInr = baseInr;
    var sellingUsd = baseUsd;
    if (offerActive) {
      if (activeProductData.offer_price_inr !== undefined && activeProductData.offer_price_inr !== null && Number(activeProductData.offer_price_inr) > 0) {
        sellingInr = Number(activeProductData.offer_price_inr) / 100;
      }
      if (activeProductData.offer_price_usd !== undefined && activeProductData.offer_price_usd !== null && Number(activeProductData.offer_price_usd) > 0) {
        sellingUsd = Number(activeProductData.offer_price_usd);
      }
    }

    var basePrice = isUsd ? sellingUsd : sellingInr;

    // Genuine original price ONLY if explicitly configured in backend and strictly higher than selling price
    var origPrice = null;
    var configuredOrigInr = activeProductData.original_price_inr ? Number(activeProductData.original_price_inr) / 100 : 0;
    var configuredOrigUsd = activeProductData.original_price_usd ? Number(activeProductData.original_price_usd) : 0;
    var configuredOrig = isUsd ? configuredOrigUsd : configuredOrigInr;
    if (configuredOrig > basePrice) {
      origPrice = configuredOrig;
    }

    var discount = 0;
    var finalPrice = basePrice;

    // ONLY trust backend-validated coupon data
    if (appliedCoupon && appliedCouponData && appliedCouponData.valid && appliedCouponData.code === appliedCoupon && appliedCouponData.currency === curr) {
      discount = Number(appliedCouponData.discountAmount || 0);
      if (appliedCouponData.finalAmount !== undefined && appliedCouponData.finalAmount !== null) {
        finalPrice = Number(appliedCouponData.finalAmount);
      } else {
        finalPrice = Math.max(1, basePrice - discount);
      }
    }

    var discountPct = 0;
    if (origPrice && origPrice > basePrice) {
      discountPct = Math.round(((origPrice - basePrice) / origPrice) * 100);
    }

    return {
      currency: curr,
      ready: true,
      symbol: isUsd ? '$' : '₹',
      basePrice: basePrice,
      origPrice: origPrice,
      discountPct: discountPct,
      discount: discount,
      finalPrice: finalPrice,
      formattedFinal: formatMoney(finalPrice, curr),
      formattedOrig: origPrice ? formatMoney(origPrice, curr) : '',
      formattedInrBase: formatMoney(sellingInr, 'INR'),
    };
  }

  function updateModalPricingDisplay() {
    var p = getComputedPrice();
    var priceEl = document.getElementById('cfModalProductPrice');
    var origEl = document.getElementById('cfModalOriginalPrice');
    var pctEl = document.getElementById('cfModalDiscountPct');
    var btn = document.getElementById('cfSubmitBtn');
    var btnLabel = document.getElementById('cfSubmitBtnLabel');
    var prefixEl = document.getElementById('cfPhonePrefix');
    var inrBtn = document.getElementById('cfModalCurrInr');
    var usdBtn = document.getElementById('cfModalCurrUsd');
    var retryBar = document.getElementById('cfPriceRetryBar');

    if (isLoadingPrice) {
      if (priceEl) priceEl.innerText = '...';
      if (origEl) origEl.classList.add('hidden');
      if (pctEl) pctEl.classList.add('hidden');
      if (retryBar) retryBar.classList.add('hidden');
      if (btn) btn.disabled = true;
      if (btnLabel) btnLabel.innerText = 'Verifying latest price...';
    } else if (!p.ready) {
      if (priceEl) priceEl.innerText = '--';
      if (origEl) origEl.classList.add('hidden');
      if (pctEl) pctEl.classList.add('hidden');
      if (retryBar) retryBar.classList.remove('hidden');
      if (btn) btn.disabled = true;
      if (btnLabel) btnLabel.innerText = 'Price unavailable — retry above';
    } else {
      if (retryBar) retryBar.classList.add('hidden');
      if (priceEl) priceEl.innerText = p.formattedFinal;
      if (origEl) {
        if (p.origPrice && p.origPrice > p.basePrice) {
          origEl.innerText = p.formattedOrig;
          origEl.classList.remove('hidden');
        } else {
          origEl.innerText = '';
          origEl.classList.add('hidden');
        }
      }
      if (pctEl) {
        if (p.discountPct > 0) {
          pctEl.innerText = p.discountPct + '% OFF';
          pctEl.classList.remove('hidden');
        } else {
          pctEl.classList.add('hidden');
        }
      }
      if (btn && !isSubmitting) btn.disabled = false;
      if (btnLabel && !isSubmitting) {
        btnLabel.innerText = p.finalPrice === 0
          ? 'Free Product'
          : ('Proceed to Pay ' + p.formattedFinal);
      }
    }

    if (prefixEl) {
      prefixEl.innerText = p.currency === 'INR' ? '+91' : '+';
    }

    if (inrBtn && usdBtn) {
      if (p.currency === 'INR') {
        inrBtn.className = 'px-2.5 py-1.5 rounded text-xs font-bold transition-all text-[#00F0FF] bg-[#00F0FF]/10 cursor-pointer';
        usdBtn.className = 'px-2.5 py-1.5 rounded text-xs font-bold transition-all text-gray-400 hover:text-white cursor-pointer';
      } else {
        usdBtn.className = 'px-2.5 py-1.5 rounded text-xs font-bold transition-all text-[#00F0FF] bg-[#00F0FF]/10 cursor-pointer';
        inrBtn.className = 'px-2.5 py-1.5 rounded text-xs font-bold transition-all text-gray-400 hover:text-white cursor-pointer';
      }
    }
  }

  function applyProductToModal(prod) {
    if (!prod) return;
    activeProductData = prod;
    priceVerified = true;
    isLoadingPrice = false;

    var nameEl = document.getElementById('cfModalProductName');
    var descEl = document.getElementById('cfModalProductDesc');
    var badgeEl = document.getElementById('cfModalLicenseBadge');
    var emailHint = document.getElementById('cfEmailHint');
    var couponInput = document.getElementById('cfModalCouponInput');
    var couponBtn = document.getElementById('cfModalCouponApplyBtn');
    var couponMsg = document.getElementById('cfModalCouponMsg');

    var hasLic = Number(prod.has_license) === 1;
    var maxDev = Number(prod.max_devices) || 2;

    if (badgeEl) {
      badgeEl.innerText = hasLic
        ? ('Lifetime Commercial License (' + maxDev + '-PC)')
        : 'Instant Digital Download';
    }
    if (nameEl) nameEl.innerText = prod.name || prod.id;
    if (descEl) descEl.innerText = prod.description || '';
    if (emailHint) {
      emailHint.innerText = hasLic
        ? 'Your official activation key & download link will be delivered to this email.'
        : 'Your download link & purchase receipt will be delivered to this email.';
    }

    if (prod.allow_coupons === 0) {
      if (couponInput) {
        couponInput.disabled = true;
        couponInput.placeholder = 'Coupons not applicable';
        couponInput.value = '';
      }
      if (couponBtn) couponBtn.disabled = true;
      appliedCoupon = '';
      appliedCouponData = null;
      if (couponMsg) {
        couponMsg.className = 'text-[11px] text-amber-400 font-semibold block';
        couponMsg.innerText = 'Coupons are not applicable to this product.';
      }
    } else {
      if (couponInput) {
        couponInput.disabled = false;
        couponInput.placeholder = 'Enter coupon code';
      }
      if (couponBtn) couponBtn.disabled = false;
      if (couponMsg && !appliedCoupon) {
        couponMsg.className = 'hidden';
      }
    }
    updateModalPricingDisplay();
  }

  async function fetchAuthoritativeProduct(productId) {
    isLoadingPrice = true;
    priceVerified = false;
    updateModalPricingDisplay();

    try {
      var res = await apiFetch('/api/products/' + encodeURIComponent(productId), {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      if (data && data.success && data.product) {
        applyProductToModal(data.product);
        if (appliedCoupon || pendingUrlCoupon) {
          var codeToCheck = appliedCoupon || pendingUrlCoupon;
          pendingUrlCoupon = '';
          var ci = document.getElementById('cfModalCouponInput');
          if (ci) ci.value = codeToCheck;
          await window.applyModalCoupon();
        }
        return true;
      }
      throw new Error('Product not found');
    } catch (err) {
      isLoadingPrice = false;
      priceVerified = false;
      activeProductData = null;
      updateModalPricingDisplay();
      showInlineNotice(
        '<span>Unable to verify product pricing from server. Please check your connection and retry.</span>',
        'error'
      );
      return false;
    }
  }

  window.retryLoadCheckoutProduct = function () {
    hideInlineNotice();
    fetchAuthoritativeProduct(activeProductId);
  };

  // Switch modal currency and revalidate any applied coupon
  window.setModalCurrency = function (curr) {
    if (curr !== 'INR' && curr !== 'USD') return;
    window.currentCurrency = curr;
    try {
      localStorage.setItem('mdk_currency', curr);
    } catch (e) {}

    if (typeof window.applyCurrencyUI === 'function') {
      window.applyCurrencyUI();
    }
    if (appliedCoupon) {
      appliedCouponData = null;
      window.applyModalCoupon();
    } else {
      updateModalPricingDisplay();
    }
  };

  // Open the Cashfree Checkout Modal
  window.openCashfreeModal = function (productId, initialCoupon) {
    loadCashfreeSDK();
    injectModalHTML();

    if (!productId || productId === 'plugin' || productId === 'mdk-ae-workflow-pro') {
      productId = 'ae-workflow-pro';
    }

    var productChanged = productId !== activeProductId;
    activeProductId = productId;

    if (productChanged) {
      appliedCoupon = '';
      appliedCouponData = null;
      var ciReset = document.getElementById('cfModalCouponInput');
      var cmReset = document.getElementById('cfModalCouponMsg');
      if (ciReset) ciReset.value = '';
      if (cmReset) cmReset.className = 'hidden';
    }

    var modal = document.getElementById('cashfreeCheckoutModal');
    if (!modal) return;
    hideInlineNotice();

    // Always verify authoritative product record from backend API
    var codeToApply = (initialCoupon && String(initialCoupon).trim())
      ? String(initialCoupon).trim().toUpperCase()
      : pendingUrlCoupon;

    if (codeToApply) {
      var couponInput = document.getElementById('cfModalCouponInput');
      if (couponInput) couponInput.value = codeToApply;
      pendingUrlCoupon = codeToApply;
    }

    fetchAuthoritativeProduct(productId);

    modal.classList.remove('opacity-0', 'pointer-events-none');
    var box = modal.querySelector('div');
    if (box) {
      box.classList.remove('scale-95');
      box.classList.add('scale-100');
    }
    document.body.classList.add('overflow-hidden');
  };

  // Close the Cashfree Checkout Modal
  window.closeCashfreeModal = function () {
    var modal = document.getElementById('cashfreeCheckoutModal');
    if (!modal) return;
    modal.classList.add('opacity-0', 'pointer-events-none');
    var box = modal.querySelector('div');
    if (box) {
      box.classList.add('scale-95');
      box.classList.remove('scale-100');
    }
    document.body.classList.remove('overflow-hidden');
  };

  // Server-only Coupon Validation (NO offline approval bypass)
  window.applyModalCoupon = async function () {
    if (isValidatingCoupon) return;
    var input = document.getElementById('cfModalCouponInput');
    var msg = document.getElementById('cfModalCouponMsg');
    var btn = document.getElementById('cfModalCouponApplyBtn');
    var val = (input ? input.value : '').trim().toUpperCase();

    if (!val) {
      appliedCoupon = '';
      appliedCouponData = null;
      if (msg) msg.className = 'hidden';
      updateModalPricingDisplay();
      return;
    }

    if (activeProductData && activeProductData.allow_coupons === 0) {
      appliedCoupon = '';
      appliedCouponData = null;
      if (msg) {
        msg.className = 'text-[11px] text-amber-400 font-semibold block';
        msg.innerText = 'Coupons are not applicable to this product.';
      }
      updateModalPricingDisplay();
      return;
    }

    isValidatingCoupon = true;
    if (btn) btn.disabled = true;
    if (msg) {
      msg.className = 'text-[11px] text-gray-400 font-bold block';
      msg.innerText = 'Validating coupon with server...';
    }

    try {
      var curr = getActiveCurrency();
      var res = await apiFetch('/api/checkout/validate-coupon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: val,
          productId: activeProductId,
          currency: curr,
        }),
      });

      if (!res.ok && res.status >= 500) {
        throw new Error('Server error ' + res.status);
      }

      var data = await res.json();
      if (data && data.valid) {
        appliedCoupon = data.code;
        appliedCouponData = Object.assign({}, data, { currency: curr });
        updateModalPricingDisplay();
        var p = getComputedPrice();
        if (msg) {
          msg.className = 'text-[11px] text-emerald-400 font-bold block';
          msg.innerText = data.message || ('✓ ' + data.code + ' Applied! Payable: ' + p.formattedFinal);
        }
      } else {
        appliedCoupon = '';
        appliedCouponData = null;
        updateModalPricingDisplay();
        if (msg) {
          msg.className = 'text-[11px] text-red-400 font-bold block';
          msg.innerText = (data && data.message) ? data.message : ('Coupon "' + val + '" is invalid or expired.');
        }
      }
    } catch (err) {
      appliedCoupon = '';
      appliedCouponData = null;
      updateModalPricingDisplay();
      if (msg) {
        msg.className = 'text-[11px] text-red-400 font-bold block';
        msg.innerText = 'Unable to verify your coupon. Please try again.';
      }
    } finally {
      isValidatingCoupon = false;
      if (btn) btn.disabled = false;
    }
  };

  function launchCashfreeModal(sessionId, mode, orderId) {
    loadCashfreeSDK(function (loaded) {
      if (!loaded || typeof window.Cashfree !== 'function') {
        showInlineNotice(
          '<div class="space-y-2">' +
            '<span class="font-bold text-red-300 block">Payment Gateway Failed to Load</span>' +
            '<p>Unable to load Cashfree secure checkout SDK. Please disable any ad-blocker or check your internet connection.</p>' +
            '<button type="button" onclick="window.handleCashfreeSubmit()" class="w-full py-2.5 px-3 rounded-lg bg-[#00F0FF] text-black font-extrabold text-xs cursor-pointer">Retry Payment</button>' +
          '</div>',
          'error'
        );
        return;
      }

      try {
        var cashfree = window.Cashfree({
          mode: mode === 'production' ? 'production' : 'sandbox',
        });

        cashfree
          .checkout({
            paymentSessionId: sessionId,
            redirectTarget: '_modal',
          })
          .then(function (result) {
            if (result && result.error) {
              var errText = result.error.message || 'Payment was cancelled or could not be completed.';
              showInlineNotice(
                '<div class="space-y-2">' +
                  '<span class="font-bold text-amber-300 block">Payment Not Completed</span>' +
                  '<p>' + escapeHtml(errText) + '</p>' +
                  '<button type="button" onclick="window.handleCashfreeSubmit()" class="w-full py-2.5 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-black font-extrabold text-xs cursor-pointer">Retry Payment</button>' +
                '</div>',
                'warning'
              );
              return;
            }
            if (result && (result.paymentDetails || result.redirect)) {
              window.closeCashfreeModal();
              window.location.href = 'activate.html?order_id=' + encodeURIComponent(orderId);
            }
          })
          .catch(function (sdkErr) {
            showInlineNotice(
              '<div class="space-y-2">' +
                '<span class="font-bold text-red-300 block">Payment Error</span>' +
                '<p>' + escapeHtml((sdkErr && sdkErr.message) || 'Payment window closed unexpectedly. Please retry.') + '</p>' +
                '<button type="button" onclick="window.handleCashfreeSubmit()" class="w-full py-2.5 px-3 rounded-lg bg-[#00F0FF] text-black font-extrabold text-xs cursor-pointer">Retry Payment</button>' +
              '</div>',
              'error'
            );
          });
      } catch (e) {
        showInlineNotice(
          '<div class="space-y-2">' +
            '<span class="font-bold text-red-300 block">Payment Initialization Error</span>' +
            '<p>' + escapeHtml(e.message || 'Unable to start payment window.') + '</p>' +
            '<button type="button" onclick="window.handleCashfreeSubmit()" class="w-full py-2.5 px-3 rounded-lg bg-[#00F0FF] text-black font-extrabold text-xs cursor-pointer">Retry Payment</button>' +
          '</div>',
          'error'
        );
      }
    });
  }

  function getEffectivePrice(prod, currency) {
    if (!prod) return null;
    var isUsd = String(currency || 'INR').toUpperCase() === 'USD';
    var offerOn = isOfferWindowActive(prod);
    if (isUsd) {
      var usd = (offerOn && prod.offer_price_usd !== undefined && prod.offer_price_usd !== null && Number(prod.offer_price_usd) >= 0)
        ? Number(prod.offer_price_usd)
        : Number(prod.price_usd || 0);
      return { amount: Math.round(usd * 100) / 100, currency: 'USD' };
    }
    var inrPaise = (offerOn && prod.offer_price_inr !== undefined && prod.offer_price_inr !== null && Number(prod.offer_price_inr) >= 0)
      ? Number(prod.offer_price_inr)
      : Number(prod.price_inr || 0);
    return { amount: Math.round(inrPaise) / 100, currency: 'INR' };
  }

  // Handle Form Submission & Cashfree Checkout Initialization
  window.handleCashfreeSubmit = async function (e) {
    if (e && e.preventDefault) e.preventDefault();
    if (isSubmitting) return;

    if (!priceVerified || !activeProductData) {
      showInlineNotice('Please wait for product pricing to verify, or click Retry above.', 'warning');
      return;
    }

    var nameInput = document.getElementById('cfCustomerName');
    var emailInput = document.getElementById('cfCustomerEmail');
    var phoneInput = document.getElementById('cfCustomerPhone');
    var btn = document.getElementById('cfSubmitBtn');
    var btnLabel = document.getElementById('cfSubmitBtnLabel');

    var customerName = nameInput ? nameInput.value.trim() : '';
    var customerEmail = emailInput ? emailInput.value.trim().toLowerCase() : '';
    var rawPhone = phoneInput ? phoneInput.value.replace(/[^0-9]/g, '') : '';
    var customerPhone = rawPhone.length > 10 ? rawPhone.slice(-10) : rawPhone;

    hideInlineNotice();

    if (!customerName || customerName.length < 2) {
      showInlineNotice('Please enter your full name.', 'error');
      return;
    }

    var emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!customerEmail || !emailPattern.test(customerEmail)) {
      showInlineNotice('Please enter a valid email address.', 'error');
      return;
    }

    if (customerPhone.length < 10) {
      showInlineNotice('Please enter a valid 10-digit mobile number.', 'error');
      return;
    }

    isSubmitting = true;
    if (btn) btn.disabled = true;
    if (btnLabel) btnLabel.innerText = 'Connecting to Cashfree Payments...';

    var curr = getActiveCurrency();
    var confirmedCoupon = (appliedCoupon && appliedCouponData && appliedCouponData.valid) ? appliedCoupon : undefined;
    var expectedPricing = getEffectivePrice(activeProductData, curr);
    var expectedAmount = expectedPricing ? expectedPricing.amount : 0;
    if (confirmedCoupon && appliedCouponData && typeof appliedCouponData.finalAmount === 'number') {
      expectedAmount = appliedCouponData.finalAmount;
    }

    try {
      var res = await apiFetch('/api/checkout/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: activeProductId,
          customerName: customerName,
          customerEmail: customerEmail,
          customerPhone: customerPhone,
          currency: curr,
          couponCode: confirmedCoupon,
        }),
      });

      var data = await res.json();

      if (res.status === 409 && data && data.requiresConfirmation) {
        var revCurr = data.currency || curr;
        var revAmt = Number(data.revisedAmount || expectedAmount);
        var revFormatted = formatMoney(revAmt, revCurr);
        // Clear invalid/expired/exhausted coupon state immediately
        appliedCoupon = '';
        appliedCouponData = null;
        var couponInputReset = document.getElementById('cfCouponInput');
        if (couponInputReset) couponInputReset.value = '';
        var couponStatusReset = document.getElementById('cfCouponStatus');
        if (couponStatusReset) {
          couponStatusReset.classList.remove('hidden');
          couponStatusReset.className = 'text-[11px] text-rose-400 font-medium mt-1';
          couponStatusReset.innerText = data.message || 'Coupon could not be applied.';
        }
        updateModalPricingDisplay();
        showInlineNotice(
          '<div class="space-y-2.5">' +
            '<span class="font-bold text-amber-300 block">Coupon Rejected — Price Updated</span>' +
            '<p class="text-amber-100">' + escapeHtml(data.message || ('Your coupon is no longer valid. Updated payable amount is ' + revFormatted + '.')) + '</p>' +
            '<div class="flex flex-col sm:flex-row gap-2 pt-1">' +
              '<button type="button" onclick="window.removeCouponAndContinue()" class="flex-1 py-2.5 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-black font-extrabold text-xs transition-colors cursor-pointer">' +
                'Remove Coupon &amp; Continue at ' + escapeHtml(revFormatted) +
              '</button>' +
              '<button type="button" onclick="window.focusAlternateCoupon()" class="flex-1 py-2.5 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold text-xs transition-colors cursor-pointer">' +
                'Apply Another Coupon' +
              '</button>' +
            '</div>' +
          '</div>',
          'warning'
        );
        return;
      }

      if (res.ok && data.success && data.paymentSessionId) {
        // Strict amount & currency verification before launching Cashfree SDK
        var serverAmount = Number(data.amount);
        var serverCurr = (data.currency || curr).toUpperCase();
        if (serverCurr !== curr.toUpperCase() || Math.abs(serverAmount - Number(expectedAmount)) > 0.01) {
          var updatedFormatted = formatMoney(serverAmount, serverCurr);
          showInlineNotice(
            '<div class="space-y-2">' +
              '<span class="font-bold text-amber-300 block">Order Amount Changed</span>' +
              '<p>The verified server total is <strong>' + escapeHtml(updatedFormatted) + '</strong>, which differs from the displayed amount. Please review and confirm before paying.</p>' +
              '<button type="button" onclick="window.refreshPriceAndReset()" class="w-full py-2.5 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-black font-extrabold text-xs cursor-pointer">Review Updated Price (' + escapeHtml(updatedFormatted) + ')</button>' +
            '</div>',
            'warning'
          );
          return;
        }

        try {
          sessionStorage.setItem('checkout_email', customerEmail);
        } catch (err) {}

        launchCashfreeModal(data.paymentSessionId, data.mode, data.orderId);
      } else if (data.error === 'INTERNATIONAL_PAYMENT_PENDING') {
        var inrEffective = getEffectivePrice(activeProductData, 'INR');
        var inrPriceObj = inrEffective ? formatMoney(inrEffective.amount, 'INR') : 'INR';
        showInlineNotice(
          '<div class="space-y-2">' +
            '<span class="font-bold text-amber-300 block">International Payment Notice</span>' +
            '<p class="text-amber-200">' + escapeHtml(data.message || 'Direct USD checkout is pending verification. You can switch to INR and pay with any international credit or debit card.') + '</p>' +
            '<button type="button" onclick="window.switchCurrencyAndPayInr()" class="w-full py-2.5 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-black font-extrabold text-xs transition-colors cursor-pointer">' +
              'Switch to INR (' + escapeHtml(inrPriceObj) + ') &amp; Review Total' +
            '</button>' +
          '</div>',
          'warning'
        );
      } else {
        showInlineNotice(
          '<div class="space-y-2">' +
            '<p>' + escapeHtml(data.message || 'Unable to initialize checkout session. Please try again.') + '</p>' +
            '<button type="button" onclick="window.handleCashfreeSubmit()" class="w-full py-2 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold text-xs cursor-pointer">Retry</button>' +
          '</div>',
          'error'
        );
      }
    } catch (err) {
      showInlineNotice(
        '<div class="space-y-2">' +
          '<p>Network error while contacting payment gateway. Please check your internet connection and try again.</p>' +
          '<button type="button" onclick="window.handleCashfreeSubmit()" class="w-full py-2 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold text-xs cursor-pointer">Retry Payment</button>' +
        '</div>',
        'error'
      );
    } finally {
      isSubmitting = false;
      if (btn && priceVerified) btn.disabled = false;
      updateModalPricingDisplay();
    }
  };

  window.removeCouponAndContinue = function () {
    appliedCoupon = '';
    appliedCouponData = null;
    var input = document.getElementById('cfCouponInput');
    if (input) input.value = '';
    hideInlineNotice();
    updateModalPricingDisplay();
    // Explicit customer click on "Remove Coupon & Continue at [revised amount]" authorizes retry at revised price
    window.handleCashfreeSubmit();
  };

  window.focusAlternateCoupon = function () {
    appliedCoupon = '';
    appliedCouponData = null;
    hideInlineNotice();
    updateModalPricingDisplay();
    var input = document.getElementById('cfCouponInput');
    if (input) {
      input.value = '';
      input.focus();
    }
  };

  window.refreshPriceAndReset = function () {
    hideInlineNotice();
    fetchAuthoritativeProduct(activeProductId);
  };

  window.switchCurrencyAndPayInr = function () {
    // Switch currency, refresh pricing, revalidate any coupon, and require explicit confirmation (NO auto-submit!)
    window.setModalCurrency('INR');
    updateModalPricingDisplay();
    var inrEffective = getEffectivePrice(activeProductData, 'INR');
    var inrLabel = inrEffective ? formatMoney(inrEffective.amount, 'INR') : 'INR';
    showInlineNotice(
      '<div class="space-y-1.5">' +
        '<span class="font-bold text-emerald-300 block">Switched to INR</span>' +
        '<p class="text-gray-200">Updated payable amount: <strong>' + escapeHtml(inrLabel) + '</strong>. Please review your details and click Proceed to confirm payment.</p>' +
      '</div>',
      'success'
    );
  };

  // Intercept and handle global primary buy triggers
  window.handlePrimaryBuy = function () {
    window.openCashfreeModal('ae-workflow-pro');
  };

  // Global event delegation for buy triggers
  document.addEventListener('click', function (e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-cashfree-checkout]') : null;
    if (target) {
      e.preventDefault();
      var prod = target.getAttribute('data-product-id') || 'ae-workflow-pro';
      var coupon = target.getAttribute('data-coupon') || '';
      window.openCashfreeModal(prod, coupon);
    }
  });

  // Keyboard navigation: Close on ESC
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      window.closeCashfreeModal();
    }
  });

  // URL parameter triggers: ?buy=plugin, ?ref=ae_trial, or ?coupon=FIRST100
  document.addEventListener('DOMContentLoaded', function () {
    loadCashfreeSDK();
    injectModalHTML();

    var params = new URLSearchParams(window.location.search);
    var buyParam = params.get('buy');
    var refParam = params.get('ref');
    var couponParam = params.get('coupon');

    if (couponParam && couponParam.trim()) {
      pendingUrlCoupon = couponParam.trim().toUpperCase();
    }

    if (buyParam === 'plugin' || buyParam === 'ae-workflow-pro' || refParam === 'ae_trial') {
      setTimeout(function () {
        window.openCashfreeModal('ae-workflow-pro', pendingUrlCoupon);
      }, 300);
    }
  });
})();
