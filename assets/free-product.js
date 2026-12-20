/**
 * Free products — tiered auto-add-to-cart
 * ------------------------------------------------
 * Each gift (sticker pack, greeting cards, scarf ...) has its own threshold. A gift is added when:
 *   cart value (excluding all gift lines) >= gift threshold
 *   AND at least one non-gift item belongs to the eligible collection ("All Products (Sitewide - Auto)")
 * Otherwise any line of that gift is removed.
 *
 * A gift can have several products (e.g. the scarf has one $0 product per color). The first product is the
 * default; the customer can switch via the swatches rendered by snippets/cart-free-scarf-chooser.liquid
 * (buttons with [data-gift-swatch]). Gift data comes from window.freeProductConfig.gifts
 * (rendered by snippets/free-product-gifts.liquid).
 *
 * Hooks the cart write endpoints (fetch + XHR) so it works from any Add to Cart entry point, with a slow
 * visibility-aware poll as a backstop. It cannot catch "Buy it now" / Shop Pay buttons, which skip the
 * cart entirely. Gift quantity is locked to 1 (stepper hidden + force-corrected). Any line of a gift
 * product is treated as a gift line, so it can't stay in a non-qualifying cart even if added from the
 * console.
 */
(function () {
  var CONFIG = window.freeProductConfig || {};
  var PRODUCT_PROPERTY_KEY = '_free_product';
  var SYNC_HEADER = 'X-Free-Product-Sync';
  var ELIGIBLE_IDS = (CONFIG.eligibleProductIds || []).map(Number);

  var GIFTS = (CONFIG.gifts || []).map(function (g) {
    var gift = {
      key: g.key,
      threshold: Number(g.threshold) || 0,
      products: g.products || []
    };
    gift.productIds = gift.products.map(function (p) { return Number(p.productId); });
    gift.variantIds = gift.products.map(function (p) { return Number(p.variantId); });
    return gift;
  }).filter(function (g) { return g.products.length > 0; });
  if (!GIFTS.length) return;

  var COMPARE_AT_BY_VARIANT = {};
  var COMPARE_AT_BY_PRODUCT = {};
  GIFTS.forEach(function (g) {
    g.products.forEach(function (p) {
      var cap = Number(p.compareAtPrice) || 0;
      if (cap > 0) {
        if (p.variantId) COMPARE_AT_BY_VARIANT[Number(p.variantId)] = cap;
        if (p.productId) COMPARE_AT_BY_PRODUCT[Number(p.productId)] = cap;
      }
    });
  });

  // Include compare-at prices for any cart items rendered by Liquid
  var CART_CAP = CONFIG.cartCompareAtPrices || {};
  Object.keys(CART_CAP).forEach(function (vid) {
    var cap = Number(CART_CAP[vid]) || 0;
    if (cap > 0) {
      COMPARE_AT_BY_VARIANT[Number(vid)] = cap;
    }
  });

  var FETCHING_HANDLES = {};
  function fetchProductCompareAt(handle) {
    if (!handle || FETCHING_HANDLES[handle]) return;
    FETCHING_HANDLES[handle] = true;
    try {
      var cached = sessionStorage.getItem('hok_cap_' + handle);
      if (cached) {
        var map = JSON.parse(cached);
        Object.keys(map).forEach(function (k) { COMPARE_AT_BY_VARIANT[Number(k)] = Number(map[k]); });
        return;
      }
    } catch (e) {}

    fetch('/products/' + handle + '.js')
      .then(function (res) { return res.json(); })
      .then(function (prod) {
        if (!prod || !Array.isArray(prod.variants)) return;
        var map = {};
        prod.variants.forEach(function (v) {
          var cap = Number(v.compare_at_price) || 0;
          if (cap > 0) {
            COMPARE_AT_BY_VARIANT[Number(v.id)] = cap;
            map[v.id] = cap;
          }
        });
        try { sessionStorage.setItem('hok_cap_' + handle, JSON.stringify(map)); } catch (e) {}
      })
      .catch(function () {});
  }

  function ensureCartCompareAtPrices(cart) {
    return; // HOK 2026-12-07: compare-at prices were only needed for Razorpay; skip the extra product requests.
    if (!cart || !Array.isArray(cart.items)) return;
    cart.items.forEach(function (item) {
      var vid = Number(item.variant_id || item.id);
      if (!COMPARE_AT_BY_VARIANT[vid] && item.handle) {
        fetchProductCompareAt(item.handle);
      }
    });
  }

  function getOrFetchCompareAt(item) {
    if (!item) return 0;
    var vid = Number(item.variant_id || item.id);
    var pid = Number(item.product_id);
    var cap = COMPARE_AT_BY_VARIANT[vid] || COMPARE_AT_BY_PRODUCT[pid] || 0;
    if (cap > 0) return cap;

    if (!item.handle) return 0;
    try {
      var cached = sessionStorage.getItem('hok_cap_' + item.handle);
      if (cached) {
        var map = JSON.parse(cached);
        Object.keys(map).forEach(function (k) { COMPARE_AT_BY_VARIANT[Number(k)] = Number(map[k]); });
        if (COMPARE_AT_BY_VARIANT[vid]) return COMPARE_AT_BY_VARIANT[vid];
      }
    } catch (e) {}

    // Fallback sync fetch if user clicks checkout before async fetch completes
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', '/products/' + item.handle + '.js', false);
      xhr.send();
      if (xhr.status === 200) {
        var prod = JSON.parse(xhr.responseText);
        if (prod && Array.isArray(prod.variants)) {
          var saveMap = {};
          prod.variants.forEach(function (v) {
            var vcap = Number(v.compare_at_price) || 0;
            if (vcap > 0) {
              COMPARE_AT_BY_VARIANT[Number(v.id)] = vcap;
              saveMap[v.id] = vcap;
            }
          });
          try { sessionStorage.setItem('hok_cap_' + item.handle, JSON.stringify(saveMap)); } catch (e) {}
          return COMPARE_AT_BY_VARIANT[vid] || 0;
        }
      }
    } catch (e) {}

    return 0;
  }

  function enrichCartForRazorpay(cart) {
    return cart; // HOK 2026-12-07: Razorpay retired. This ran on every cart read and fetched product data with blocking requests (froze the page ~0.6 s per product).
    if (!cart || !Array.isArray(cart.items)) return cart;
    // Keep paid products at the top and free gifts below them
    cart.items.sort(function (a, b) {
      var aGift = isGiftItem(a);
      var bGift = isGiftItem(b);
      if (aGift === bGift) return 0;
      return aGift ? 1 : -1;
    });
    // Only expose compare_at_price (Razorpay uses it for the strike-through, for paid items and free
    // gifts alike). Do NOT touch original_price / original_line_price (Razorpay adds those into the
    // Grand Total), total_discount or discount allocations (Razorpay then refuses coupon codes).
    cart.items.forEach(function (item) {
      var cap = getOrFetchCompareAt(item);
      var currentPrice = Number(item.price != null ? item.price : item.line_price);
      if (cap > currentPrice) {
        item.compare_at_price = cap;
      }
    });
    return cart;
  }

  function enrichRazorpayOptions(opts) {
    if (!opts || typeof opts !== 'object') return opts;
    if (opts.shopify_cart) enrichCartForRazorpay(opts.shopify_cart);
    if (opts.cart && Array.isArray(opts.cart.line_items)) {
      opts.cart.line_items.sort(function (a, b) {
        var aGift = isGiftItem(a);
        var bGift = isGiftItem(b);
        if (aGift === bGift) return 0;
        return aGift ? 1 : -1;
      });
      opts.cart.line_items.forEach(function (li) {
        var cap = giftCompareAt(li);
        if (cap > 0) {
          li.compare_at_price = cap;
        }
      });
    }
    return opts;
  }

  function hookRazorpayPrototype(Rzp) {
    if (typeof Rzp !== 'function' || !Rzp.prototype || Rzp.prototype.__freeProductHooked) return;
    var origOpen = Rzp.prototype.open;
    if (typeof origOpen !== 'function') return;
    Rzp.prototype.open = function () {
      try {
        if (typeof this.get === 'function') enrichRazorpayOptions(this.get());
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };
    Rzp.prototype.__freeProductHooked = true;
  }

  // HOK 2026-12-09: Razorpay is retired (GoKwik is the checkout), so this hook is switched off but kept.
  // To switch back to Razorpay Magic Checkout: remove the /* and */ around this block, restore the bodies of
  // enrichCartForRazorpay() and the compare-at fetch above (they now return early), and un-comment
  // {% render 'razorpay-magic-checkout' %} in layout/theme.liquid.
  /*
  (function installRazorpayHook() {
    if (typeof window.Razorpay === 'function') {
      hookRazorpayPrototype(window.Razorpay);
    }
    try {
      var internal = window.Razorpay;
      Object.defineProperty(window, 'Razorpay', {
        configurable: true,
        enumerable: true,
        get: function () {
          if (typeof internal === 'function') hookRazorpayPrototype(internal);
          return internal;
        },
        set: function (val) {
          internal = val;
          if (typeof val === 'function') hookRazorpayPrototype(val);
        }
      });
    } catch (e) {}
  })();
  */

  var busy = false;
  var queued = false;
  var lastCart = null; // most recent cart snapshot, lets a swatch click skip the initial /cart.js read
  var pendingWrites = 0; // theme cart writes currently in flight

  function mark(headers) {
    headers = headers || {};
    headers[SYNC_HEADER] = '1';
    return headers;
  }

  // --- Quiet cart writes (2026-12-15) ---
  // Shopify (and Klaviyo, Meta, Google via Shopify's events) count an "add to cart" every time ANY script calls
  // /cart/add, by watching window.fetch / XMLHttpRequest. This file adds gifts, swaps scarf colours and re-adds the
  // whole cart to put gifts last, so one real add was being counted many times. Gift adds, removals, colour swaps,
  // re-ordering and clears now go through the browser's own fetch from a hidden same-site frame, which those
  // watchers don't see. The shopper's own add (theme button, quick add, Buy Now product) still goes through the
  // normal fetch and is counted once. Same cart and cookies; falls back to the normal fetch if the frame fails.
  var quietFrame = null;
  function quietFetch(url, init) {
    try {
      if (!quietFrame || !quietFrame.isConnected || !quietFrame.contentWindow) {
        quietFrame = document.createElement('iframe');
        quietFrame.style.display = 'none';
        quietFrame.setAttribute('aria-hidden', 'true');
        quietFrame.setAttribute('tabindex', '-1');
        (document.body || document.documentElement).appendChild(quietFrame);
      }
      var w = quietFrame.contentWindow;
      if (w && typeof w.fetch === 'function') {
        return w.fetch.call(w, new URL(url, location.href).href, init);
      }
    } catch (e) { dbg('quiet fetch unavailable, using normal fetch'); }
    return fetch(url, init);
  }

  // Opt-in debug log: open any page with ?fpdebug=1 (or localStorage.freeProductDebug = '1').
  var DEBUG = /[?&]fpdebug=1/.test(location.search);
  try { DEBUG = DEBUG || localStorage.getItem('freeProductDebug') === '1'; } catch (e) {}
  function dbg(msg) { if (DEBUG) console.log('[free-product ' + Math.round(performance.now()) + 'ms] ' + msg); }

  function getCart() {
    return fetch('/cart.js', { headers: mark({}) }).then(function (r) { return r.json(); }).then(function (c) {
      lastCart = c;
      trackAddedOrder(c);
      if (pendingWrites === 0) cartDirty = false;
      ensureCartCompareAtPrices(c);
      updateHeaderTracker(c);
      return c;
    });
  }

  function giftOf(item) {
    for (var i = 0; i < GIFTS.length; i++) {
      if (GIFTS[i].productIds.indexOf(item.product_id) !== -1) return GIFTS[i];
    }
    return null;
  }
  function isGiftItem(item) { return !!giftOf(item); }

  // Cart value without any gift line, and whether a non-gift item is in the eligible collection.
  // Gift cards never count: not towards the threshold and not for eligibility (2026-11-02).
  // Must match the Liquid total in snippets/cart-free-scarf-tracker.liquid and sections/freebie-section.liquid.
  function totals(cart) {
    var total = 0;
    var hasEligible = false;
    cart.items.forEach(function (item) {
      if (isGiftItem(item)) return;
      if (item.gift_card === true) return;
      total += (item.final_line_price != null ? item.final_line_price : item.line_price);
      if (ELIGIBLE_IDS.indexOf(item.product_id) !== -1) hasEligible = true;
    });
    return { total: total, hasEligible: hasEligible };
  }

  function qualifies(gift, t) {
    return t.total >= gift.threshold && t.hasEligible;
  }

  function choiceKey(gift) { return 'freeProductChoice_' + gift.key; }

  // Scarf colour choice (2026-12-07): the colour already in the cart wins, so several open tabs never fight over
  // it. A swatch click is honoured straight away and also remembered (shared by all tabs, for 2 hours) for when the
  // gift is added again later. Otherwise the first product (theme setting slot 1, now Sky Blue) is the default.
  var pendingChoice = {};
  function saveChoice(gift, variantId) {
    pendingChoice[gift.key] = { v: variantId, t: Date.now() };
    try { localStorage.setItem(choiceKey(gift), JSON.stringify({ v: variantId, t: Date.now() })); } catch (e) {}
  }
  function forgetChoice(gift) {
    delete pendingChoice[gift.key];
    try { localStorage.removeItem(choiceKey(gift)); } catch (e) {}
    try { sessionStorage.removeItem(choiceKey(gift)); } catch (e) {}
  }
  function storedChoice(gift) {
    try {
      var s = JSON.parse(localStorage.getItem(choiceKey(gift)) || 'null');
      if (s && Date.now() - Number(s.t) < 2 * 3600 * 1000 && gift.variantIds.indexOf(Number(s.v)) !== -1) return Number(s.v);
    } catch (e) {}
    return null;
  }
  function chosenVariant(gift, lines) {
    var p = pendingChoice[gift.key];
    if (p && Date.now() - p.t < 15000 && gift.variantIds.indexOf(p.v) !== -1) return p.v; // swatch just clicked
    if (lines.length && gift.variantIds.indexOf(lines[0].variant_id) !== -1) return lines[0].variant_id; // keep the cart's colour
    var s = storedChoice(gift);
    if (s) return s;
    return gift.variantIds[0]; // first product (slot 1) is the default
  }

  function itemFor(variantId) {
    var props = {};
    props[PRODUCT_PROPERTY_KEY] = 'true';
    return { id: variantId, quantity: 1, properties: props };
  }

  function postAdd(items) {
    return quietFetch('/cart/add.js', {
      method: 'POST',
      headers: mark({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ items: items })
    });
  }

  // One request for all new gifts; if it fails (e.g. one variant sold out) fall back to one by one.
  function addGifts(variantIds) {
    if (!variantIds.length) return Promise.resolve();
    return postAdd(variantIds.map(itemFor)).then(function (r) {
      if (r && r.ok) return;
      console.warn('[free-product] batch add failed', r && r.status);
      return variantIds.reduce(function (chain, id) {
        return chain.then(function () {
          return postAdd([itemFor(id)]).then(function (res) {
            if (res && !res.ok) {
              // forget a choice that can't be added so the default is used next time
              GIFTS.forEach(function (g) {
                if (g.variantIds.indexOf(id) !== -1) forgetChoice(g);
              });
            }
          });
        });
      }, Promise.resolve());
    });
  }

  function setQuantity(line, qty) {
    return quietFetch('/cart/change.js', {
      method: 'POST',
      headers: mark({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ id: line.key, quantity: qty })
    });
  }

  function removeLines(lines) {
    return lines.reduce(function (chain, line) {
      return chain.then(function () { return setQuantity(line, 0); });
    }, Promise.resolve());
  }

  function refreshCartUI() {
    if (isQuiet()) { quietMissed = true; return Promise.resolve(); } // GoKwik is opening: later
    dbg('re-render cart (our refresh)');
    document.dispatchEvent(new CustomEvent('cart:refresh'));

    // The theme's cart drawer is a <cart-items id="cart-items"> element with its own refresh method,
    // which re-renders lines, tracker and swatches without a reload.
    var cartItems = document.getElementById('cart-items');
    if (cartItems && typeof cartItems.renderAndShowItems === 'function') {
      try {
        var result = cartItems.renderAndShowItems(!restoring);
        return (result && typeof result.then === 'function') ? result : Promise.resolve();
      } catch (e) {
        console.warn('[free-product] renderAndShowItems failed, falling back to generic refresh', e);
      }
    }

    return fetch('/cart?sections=cart-drawer,cart-icon-bubble,cart-live-region-text')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (sections) {
        if (!sections) return;
        Object.keys(sections).forEach(function (id) {
          var el = document.getElementById(id);
          if (!el) return;
          var tmp = document.createElement('div');
          tmp.innerHTML = sections[id];
          var replacement = tmp.querySelector('#' + id) || tmp.firstElementChild;
          if (replacement) el.replaceWith(replacement);
        });
      })
      .catch(function () {});
  }

  // Disables the gift lines' quantity stepper (matched by data-index = cart position).
  function lockQuantityControls(cart) {
    var inputs = document.querySelectorAll('input[name="updates[]"][data-index]');
    for (var i = 0; i < inputs.length; i++) {
      var input = inputs[i];
      var item = cart.items[parseInt(input.getAttribute('data-index'), 10) - 1];
      if (!item || !isGiftItem(item)) continue;

      input.readOnly = true;
      input.setAttribute('tabindex', '-1');
      input.setAttribute('aria-disabled', 'true');
      input.style.pointerEvents = 'none';

      var wrapper = input.closest('quantity-input') || input.parentElement;
      if (!wrapper) continue;
      var buttons = wrapper.querySelectorAll('button[name="plus"], button[name="minus"]');
      for (var b = 0; b < buttons.length; b++) {
        buttons[b].disabled = true;
        buttons[b].setAttribute('aria-disabled', 'true');
        buttons[b].style.opacity = '0.35';
        buttons[b].style.pointerEvents = 'none';
      }
    }
  }

  // Works out what every gift needs and runs it. Returns a promise if the cart was changed, else null.
  function applyRules(cart) {
    var t = totals(cart);
    var removes = [];
    var fixes = [];
    var adds = [];

    // Legacy cleanup (2026-11-04): remove leftover free-Twilly lines (_free_gift = 'true') from carts saved
    // before the Twilly offer was retired on 2026-11-02; may be removed once old carts have expired (~2 weeks).
    cart.items.forEach(function (item) {
      if (item.properties && item.properties._free_gift === 'true') {
        removes.push(item);
      }
    });

    GIFTS.forEach(function (gift) {
      var lines = cart.items.filter(function (i) { return giftOf(i) === gift; });
      // 2026-12-04: real gift lines are back in the cart (all three tiers auto-added, scarf defaults to the first
      // colour), so every checkout entry point carries them. GoKwik freebies must be OFF in the GoKwik dashboard.
      // Not qualifying = remove any line of that gift.
      if (!qualifies(gift, t)) {
        removes = removes.concat(lines);
        return;
      }
      var want = chosenVariant(gift, lines);
      var keep = null;
      lines.forEach(function (l) { if (!keep && l.variant_id === want) keep = l; });
      lines.forEach(function (l) { if (l !== keep) removes.push(l); });
      if (!keep) adds.push(want);
      else if (keep.quantity !== 1) fixes.push(keep);
    });

    if (!removes.length && !fixes.length && !adds.length) return null;
    dbg('apply: remove ' + removes.length + ', fix ' + fixes.length + ', add ' + adds.length);
    return removeLines(removes)
      .then(function () {
        return fixes.reduce(function (chain, line) {
          return chain.then(function () { return setQuantity(line, 1); });
        }, Promise.resolve());
      })
      .then(function () { return addGifts(adds); });
  }

  function sync() {
    if (isQuiet()) { quietMissed = true; return; } // GoKwik is opening: later
    if (busy) { queued = true; return; }
    busy = true;
    getCart()
      .then(function (cart) {
        lockQuantityControls(cart);
        var change = applyRules(cart);
        if (!change) return;
        return change.then(refreshCartUI).then(getCart).then(lockQuantityControls);
      })
      .catch(function (err) { console.warn('[free-product] sync failed', err); })
      .finally(function () {
        busy = false;
        if (queued) { queued = false; sync(); } else { scheduleSort(); }
      });
  }

  // Fast color swap: add the new color first (so the cart never has 0 of that gift), then remove the old
  // line. 3 requests (add, remove, re-render) instead of the full sync's 5.
  function swapGift(oldLine, variantId, chooser) {
    busy = true;
    postAdd([itemFor(variantId)])
      .then(function (r) {
        if (!r.ok) throw new Error('add failed ' + r.status);
        return setQuantity(oldLine, 0);
      })
      .then(function (r) { return r.json(); })
      .then(function (cart) {
        lastCart = cart;
        return refreshCartUI().then(function () { lockQuantityControls(cart); });
      })
      .catch(function (err) {
        console.warn('[free-product] swap failed, falling back to full sync', err);
        GIFTS.forEach(forgetChoice);
        releaseSwatchHold(false);
        queued = true;
      })
      .finally(function () {
        if (chooser) chooser.style.opacity = '';
        busy = false;
        if (queued) { queued = false; sync(); }
      });
  }

  // --- Swatch hold (2026-12-08) ---
  // A drawer redraw that lands while a colour change is still being saved shows the cart's old colour, so the
  // ring jumped back to the old swatch for a moment. Until the cart has the new colour (or 15 s pass), any freshly
  // drawn swatch group keeps the clicked colour selected and stays dimmed. Display only: cart logic is unchanged.
  var swatchHold = null;
  function setSwatchGroup(group, variantId, dim) {
    var btns = group.querySelectorAll('[data-gift-swatch]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', Number(btns[i].getAttribute('data-variant-id')) === variantId ? 'true' : 'false');
    }
    var chooser = group.closest('.gift-scarf-chooser');
    if (chooser) chooser.style.opacity = dim ? '0.6' : '';
  }
  function releaseSwatchHold(redraw) {
    if (!swatchHold) return;
    clearTimeout(swatchHold.timer);
    swatchHold = null;
    var held = document.querySelectorAll('[data-hok-held]');
    for (var i = 0; i < held.length; i++) {
      held[i].removeAttribute('data-hok-held');
      var chooser = held[i].closest('.gift-scarf-chooser');
      if (chooser) chooser.style.opacity = '';
    }
    if (redraw) refreshCartUI();
  }
  function applySwatchHold() {
    if (!swatchHold) return;
    var hold = swatchHold;
    var caughtUp = false;
    var groups = [];
    var btns = document.querySelectorAll('[data-gift-swatch]');
    for (var i = 0; i < btns.length; i++) {
      var group = btns[i].parentNode;
      if (groups.indexOf(group) !== -1) continue;
      groups.push(group);
      if (group.hasAttribute('data-hok-held')) continue; // already patched
      if (hold.gift.variantIds.indexOf(Number(btns[i].getAttribute('data-variant-id'))) === -1) continue;
      var pressed = group.querySelector('[aria-pressed="true"]');
      if (pressed && Number(pressed.getAttribute('data-variant-id')) === hold.v) { caughtUp = true; continue; }
      group.setAttribute('data-hok-held', '1');
      setSwatchGroup(group, hold.v, true);
    }
    if (caughtUp) releaseSwatchHold(false);
  }
  function startSwatchHold(gift, variantId, group) {
    releaseSwatchHold(false);
    swatchHold = { gift: gift, v: variantId };
    swatchHold.timer = setTimeout(function () { releaseSwatchHold(true); }, 15000);
    if (group) { group.setAttribute('data-hok-held', '1'); setSwatchGroup(group, variantId, true); }
  }
  try {
    new MutationObserver(function () { if (swatchHold) applySwatchHold(); })
      .observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  // --- Color swatches ---
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-gift-swatch]');
    if (!btn) return;
    e.preventDefault();
    var variantId = Number(btn.getAttribute('data-variant-id'));
    var gift = null;
    GIFTS.forEach(function (g) { if (g.variantIds.indexOf(variantId) !== -1) gift = g; });
    if (!gift) return;
    saveChoice(gift, variantId);
    // Instant visual feedback, before any network call
    var all = btn.parentNode.querySelectorAll('[data-gift-swatch]');
    for (var i = 0; i < all.length; i++) all[i].setAttribute('aria-pressed', all[i] === btn ? 'true' : 'false');

    var lines = lastCart ? lastCart.items.filter(function (it) { return giftOf(it) === gift; }) : [];
    if (!(lines.length === 1 && lines[0].variant_id === variantId)) startSwatchHold(gift, variantId, btn.parentNode);
    if (!busy && lines.length === 1 && lines[0].variant_id !== variantId && qualifies(gift, totals(lastCart))) {
      var chooser = btn.closest('.gift-scarf-chooser');
      if (chooser) chooser.style.opacity = '0.6';
      swapGift(lines[0], variantId, chooser);
    } else {
      sync();
    }
  });

  // Matches /cart/add, /cart/change, /cart/update, /cart/clear with or without ".js" (this theme's
  // routes.cart_change_url / cart_update_url have no ".js").
  var CART_WRITE_RE = /\/cart\/(add|change|update|clear)(\.js)?(\?|$)/;
  function isCartWrite(url) {
    return CART_WRITE_RE.test(String(url || ''));
  }

  function updateDrawerEmptyState(cart) {
    var drawer = document.getElementById('drawer-cart');
    if (!drawer) return;
    var header = drawer.querySelector('.drawer-header');
    var isEmpty = (cart && typeof cart.item_count === 'number' && cart.item_count === 0) ||
                  !!drawer.querySelector('.empty-cart-notice');
    if (isEmpty) {
      drawer.classList.add('is-empty');
      if (header) header.classList.add('is-empty');
    } else {
      drawer.classList.remove('is-empty');
      if (header) header.classList.remove('is-empty');
    }
  }

  // Header gift tracker strip: re-renders the header section server-side (Section Rendering API) so the
  // strip is the exact same markup/messages as the cart tracker (cart-free-scarf-tracker.liquid).
  // Only fetches when the cart actually changed (subtotal / lines / quantities).
  var headerTrackerSig = null;
  var headerTrackerSeq = 0;
  function cartSignature(cart) {
    if (!cart || !cart.items) return 'empty';
    return cart.items_subtotal_price + '|' + cart.items.map(function (i) { return i.key + ':' + i.quantity; }).join(',');
  }
  // Live gift trackers outside the cart: the header strip and the homepage Freebie Section.
  // Each is re-rendered server-side (Section Rendering API, one request for all) so it always shows
  // exactly what the cart tracker shows.
  function liveTrackerTargets() {
    var targets = [];
    var strip = document.getElementById('HeaderTrackerStrip');
    if (strip && strip.getAttribute('data-section-id')) {
      targets.push({ id: strip.getAttribute('data-section-id'), selector: '#HeaderTrackerStrip .header-tracker-strip__inner' });
    }
    var sections = document.querySelectorAll('[data-live-tracker][data-section-id]');
    for (var i = 0; i < sections.length; i++) {
      var sid = sections[i].getAttribute('data-section-id');
      targets.push({ id: sid, selector: '#' + sections[i].id + ' [data-live-tracker-inner]' });
    }
    return targets;
  }
  function domTrackersMatchSubtotal(subtotal) {
    var want = String(subtotal || 0);
    var els = document.querySelectorAll('#HeaderTrackerStrip [data-cart-subtotal], [data-live-tracker] [data-cart-subtotal]');
    if (!els.length) return true;
    for (var i = 0; i < els.length; i++) {
      if (els[i].getAttribute('data-cart-subtotal') !== want) return false;
    }
    return true;
  }
  // Header cart count (2026-12-07). The theme only updates [data-cart-count] on its own 'cart:update'
  // event, so cart writes made here (Buy Now, gift add/remove, sorting) left it stale (e.g. 0 after Buy Now).
  function syncCartCount(cart) {
    if (!cart || typeof cart.item_count !== 'number') return;
    var n = cart.item_count;
    var blips = document.querySelectorAll('[data-cart-count]');
    for (var i = 0; i < blips.length; i++) {
      var b = blips[i];
      if (String(b.textContent).trim() !== String(n)) b.textContent = n;
      var btn = b.closest('.cart-button');
      if (n === 0) { b.setAttribute('hidden', true); if (btn) btn.classList.remove('has-count-visible'); }
      else { b.removeAttribute('hidden'); if (btn) btn.classList.add('has-count-visible'); }
    }
  }
  function updateHeaderTracker(cart) {
    try { syncCartCount(cart); } catch (e) {}
    if (isQuiet()) { quietMissed = true; return; } // GoKwik is opening: later
    var targets = liveTrackerTargets();
    if (!targets.length) return;
    if (cart === undefined) return; // page load: server-rendered markup is already correct
    var sig = cartSignature(cart);
    var domMatches = domTrackersMatchSubtotal(cart.items_subtotal_price);
    if (headerTrackerSig === null && domMatches) { headerTrackerSig = sig; return; } // first known cart matches DOM
    if (sig === headerTrackerSig && domMatches) return;
    headerTrackerSig = sig;
    var ids = [];
    targets.forEach(function (t) { if (ids.indexOf(t.id) === -1) ids.push(t.id); });
    var seq = ++headerTrackerSeq;
    var root = (window.Shopify && Shopify.routes && Shopify.routes.root) || '/';
    fetch(root + '?sections=' + ids.slice(0, 5).map(encodeURIComponent).join(','), { headers: mark({}) })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (seq !== headerTrackerSeq || !json) return;
        targets.forEach(function (t) {
          if (!json[t.id]) return;
          var doc = new DOMParser().parseFromString(json[t.id], 'text/html');
          var fresh = doc.querySelector(t.selector);
          var current = document.querySelector(t.selector);
          if (fresh && current) {
            current.innerHTML = fresh.innerHTML;
            if (fresh.hasAttribute('data-cart-subtotal')) {
              current.setAttribute('data-cart-subtotal', fresh.getAttribute('data-cart-subtotal'));
            }
          }
        });
      })
      .catch(function (err) { console.warn('[free-product] live tracker refresh failed', err); });
  }

  // True when the cart has lines but every one of them is a free gift (paid items are gone).
  function onlyFreeLines(cart) {
    return !!cart && cart.items && cart.items.length > 0 && cart.items.every(isGiftItem);
  }

  // Instantly empty a cart that only holds free gifts: one request, no extra cart read.
  function clearFree() {
    if (busy) { queued = true; return; }
    busy = true;
    quietFetch('/cart/clear.js', { method: 'POST', headers: mark({ 'Content-Type': 'application/json' }) })
      .then(function () {
        lastCart = null;
        updateHeaderTracker({ items: [], items_subtotal_price: 0 });
        return refreshCartUI();
      })
      .catch(function (err) { console.warn('[free-product] clear failed', err); })
      .finally(function () {
        busy = false;
        if (queued) { queued = false; sync(); }
      });
  }

  // Reads the cart JSON returned by a theme cart write (change/update/clear return the full cart;
  // add returns only the added lines, so it has no item_count) and reacts immediately.
  function onCartWrite(cart) {
    if (cart && typeof cart.item_count === 'number') {
      lastCart = cart;
      ensureCartCompareAtPrices(cart);
      updateDrawerEmptyState(cart);
      updateHeaderTracker(cart);
      if (onlyFreeLines(cart)) { clearFree(); return; }
    }
    sync();
  }

  // Waits (max ~5 s) until a running sync finishes.
  function waitIdle() {
    return new Promise(function (resolve) {
      var waited = 0;
      (function check() {
        if (!busy || waited > 5000) return resolve();
        waited += 50;
        setTimeout(check, 50);
      })();
    });
  }

  // Runs the rules right now WITHOUT re-rendering: used while the theme's own add-to-cart response is
  // being held, so the theme's single render already contains the free gifts.
  function ensureBeforeRender() {
    if (busy) return waitIdle();
    busy = true;
    dbg('ensure gifts before theme render');
    return getCart()
      .then(function (cart) {
        var change = applyRules(cart);
        return change ? change.then(getCart) : null;
      })
      .catch(function (err) { console.warn('[free-product] pre-render sync failed', err); })
      .finally(function () {
        busy = false;
        dbg('ensure done');
        if (queued) { queued = false; sync(); }
      });
  }

  // --- Patch fetch: AJAX add-to-cart from home page, PDP, sticky ATC, cart drawer, etc. ---
  var originalFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var isOwn = init && init.headers && (init.headers[SYNC_HEADER] || (init.headers.get && init.headers.get(SYNC_HEADER)));
    var promise = originalFetch.apply(this, arguments);
    if (DEBUG && /section_id=/.test(url)) dbg('theme/section render request: ' + url);
    if (!isOwn && /\/cart\.js(\?|$)/.test(url)) {
      return promise.then(function (res) {
        if (!res || !res.ok) return res;
        return res.clone().json().then(function (cart) {
          ensureCartCompareAtPrices(cart);
          enrichCartForRazorpay(cart);
          return new Response(JSON.stringify(cart), {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers
          });
        }, function () { return res; });
      });
    }
    if (isCartWrite(url) && !isOwn) {
      pendingWrites++;
      cartDirty = true;
      restoring = false;
      if (!busy) dropSafetyCopy(); // the shopper changed the cart: an old copy no longer applies
      var isAdd = /\/cart\/add/.test(url);
      var settle = function () { pendingWrites = Math.max(0, pendingWrites - 1); };
      return promise.then(function (res) {
        if (isAdd) {
          // Hold the theme's add response until the gifts are in (capped at 4 s), so the theme's own
          // re-render shows the product AND the gifts in one go instead of 2-3 reloads.
          var held = res.ok ? Promise.race([ensureBeforeRender(), new Promise(function (r) { setTimeout(r, 4000); })]) : Promise.resolve();
          return held.then(function () {
            settle();
            dbg('release theme add response');
            setTimeout(sync, 1500); // backstop check; does nothing if the cart is already right
            return res;
          });
        }
        settle();
        res.clone().json().then(onCartWrite, function () { sync(); });
        return res;
      }, function (err) { settle(); throw err; });
    }
    return promise;
  };

  // --- Patch XMLHttpRequest: some themes/apps still use XHR for cart calls ---
  var originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__freeProductCartWrite = isCartWrite(url);
    this.__freeProductIsAdd = /\/cart\/add/.test(String(url || ''));
    return originalOpen.apply(this, arguments);
  };
  var originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__freeProductCartWrite) {
      cartDirty = true;
      var xhr = this;
      this.addEventListener('loadend', function () {
        var cart = null;
        if (!xhr.__freeProductIsAdd && (xhr.responseType === '' || xhr.responseType === 'text')) {
          try { cart = JSON.parse(xhr.responseText); } catch (e) {}
        }
        onCartWrite(cart);
      });
    }
    return originalSend.apply(this, arguments);
  };

  // Replaced 2026-11-02 by assets/cart-checkout-guard.js (submit + click, capture on window). Kept for reference.
  /*
  // --- Checkout guard: never let Buy Now / Checkout run on a cart that only holds free gifts
  // (Razorpay shows "Your cart is empty" for a zero-value cart). Capture phase, so this runs before the
  // Razorpay button's own handler. If a theme cart write is still in flight the click is also held back;
  // the customer can simply click again once the cart has settled. ---
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest(
      'button[name="checkout"], [name="checkout"], magic-checkout-btn, .magic-cart-btn, .magic-cart-btn__parent, a[href*="/checkout"]'
    );
    if (!t) return;
    if (pendingWrites > 0 || onlyFreeLines(lastCart)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (onlyFreeLines(lastCart)) clearFree(); else sync();
    }
  }, true);
  */
  // --- Pre-checkout ordering (2026-12-04) ---
  // Shopify lists cart lines, and so the order's lines, newest first and has no "reorder" call. Right before
  // checkout the cart is cleared and re-added so the order reads: first paid item added, later paid items, then
  // the free gifts (sticker, cards, scarf). Each add goes on top, so lines are re-added in reverse. The added
  // order of paid lines is kept per line key in localStorage (a re-added line keeps its key). Properties (scarf
  // colour), quantities, selling plans, note, attributes and cart codes are kept. Never rejects: on any error
  // checkout goes ahead with the cart as it is. Used by snippets/gokwik.liquid (Buy Now + cart checkout).
  var SEQ_KEY = 'hokLineSeq';
  function readSeq() {
    try { return JSON.parse(localStorage.getItem(SEQ_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeSeq(map) {
    try { localStorage.setItem(SEQ_KEY, JSON.stringify(map)); } catch (e) {}
  }
  // Numbers every new paid line. New lines found together are numbered oldest first (the cart holds them
  // newest first). Keys no longer in the cart are dropped.
  function trackAddedOrder(cart) {
    if (!cart || !Array.isArray(cart.items)) return;
    var seq = readSeq();
    var next = Number(seq.__next) || 1;
    var fresh = {};
    var paid = cart.items.filter(function (i) { return !isGiftItem(i); });
    for (var i = paid.length - 1; i >= 0; i--) {
      var k = paid[i].key;
      if (seq[k]) { fresh[k] = seq[k]; } else { fresh[k] = next; next++; }
    }
    fresh.__next = next;
    writeSeq(fresh);
  }

  function orderedForCheckout(cart, seq) {
    var paid = [];
    var gifts = [];
    cart.items.forEach(function (it, idx) { (isGiftItem(it) ? gifts : paid).push({ it: it, idx: idx }); });
    paid.sort(function (a, b) {
      var sa = seq[a.it.key] || Infinity;
      var sb = seq[b.it.key] || Infinity;
      if (sa === sb) return b.idx - a.idx; // unknown lines: oldest (lowest in the cart) first
      return sa < sb ? -1 : 1;
    });
    gifts.sort(function (a, b) {
      var ga = GIFTS.indexOf(giftOf(a.it));
      var gb = GIFTS.indexOf(giftOf(b.it));
      return ga === gb ? a.idx - b.idx : ga - gb;
    });
    return paid.map(function (x) { return x.it; }).concat(gifts.map(function (x) { return x.it; }));
  }

  function sameKeys(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) { if (a[i].key !== b[i].key) return false; }
    return true;
  }

  function lineToItem(l) {
    var it = { id: l.variant_id, quantity: l.quantity };
    if (l.properties && Object.keys(l.properties).length) it.properties = l.properties;
    if (l.selling_plan_allocation && l.selling_plan_allocation.selling_plan) {
      it.selling_plan = l.selling_plan_allocation.selling_plan.id;
    }
    return it;
  }

  function postJSON(url, body) {
    return quietFetch(url, {
      method: 'POST',
      headers: mark({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
  }

  function addOneByOne(addList) {
    return addList.reduce(function (chain, item) {
      return chain.then(function () {
        return postJSON('/cart/add.js', { items: [item] }).then(function (res) {
          if (!res.ok) console.warn('[free-product] re-add failed for variant', item.id, res.status);
        });
      });
    }, Promise.resolve());
  }

  // --- Cart safety copy (HOK 2026-12-20) ---
  // Sorting empties the cart and adds everything back (about 1 s, longer on slow data). If the shopper opened another
  // page in that moment, the add was never sent and the bag was lost. The paid lines are now noted in this tab before
  // emptying, removed once the cart is confirmed full again, and put back by restoreAfterInterrupt() on the next page.
  var SAFETY_KEY = 'hokCartRebuild';
  var SAFETY_MS = 60000;
  var restoring = false; // true while a bag is being put back: the cart sidebar must not open by itself
  function saveSafetyCopy(cart) {
    var paid = cart.items.filter(function (i) { return !isGiftItem(i); }).map(lineToItem);
    if (!paid.length) return;
    try {
      sessionStorage.setItem(SAFETY_KEY, JSON.stringify({
        t: Date.now(),
        items: paid,
        all: cart.items.map(lineToItem), // checkout order: bags first, then the gifts
        note: cart.note || '',
        attributes: cart.attributes || {},
        codes: (cart.discount_codes || []).map(function (c) { return c.code; }).filter(Boolean)
      }));
    } catch (e) {}
  }
  function dropSafetyCopy() {
    try { sessionStorage.removeItem(SAFETY_KEY); } catch (e) {}
  }
  function readSafetyCopy() {
    var copy = null;
    try { copy = JSON.parse(sessionStorage.getItem(SAFETY_KEY) || 'null'); } catch (e) {}
    if (!copy || !copy.items || !copy.items.length) return null;
    if (Date.now() - copy.t > SAFETY_MS) { dropSafetyCopy(); return null; }
    return copy;
  }
  // The paid lines of `lines`, in the order of `wanted`; unknown lines last.
  function orderLike(lines, wanted) {
    var rank = function (l) {
      for (var i = 0; i < wanted.length; i++) {
        if (wanted[i].id === l.variant_id && JSON.stringify(wanted[i].properties || {}) === JSON.stringify(l.properties || {})) return i;
      }
      return wanted.length;
    };
    return lines.filter(function (l) { return !isGiftItem(l); }).sort(function (a, b) { return rank(a) - rank(b); });
  }
  // Runs on page load. Resolves when the cart is whole again; does nothing when there is no copy.
  function restoreAfterInterrupt() {
    var copy = readSafetyCopy();
    if (!copy || busy) return Promise.resolve();
    busy = true; // checkout and the gift rules wait for this
    var missingFrom = function (cart) {
      return copy.items.filter(function (want) {
        return !cart.items.some(function (l) {
          return l.variant_id === want.id && JSON.stringify(l.properties || {}) === JSON.stringify(want.properties || {});
        });
      });
    };
    var pause = function () { return new Promise(function (r) { setTimeout(r, 700); }); };
    // Two reads: a request sent by the previous page may still be finishing.
    return getCart()
      .then(function (c) { return missingFrom(c).length ? pause().then(getCart) : c; })
      .then(function (c) {
        if (!readSafetyCopy()) return false; // the shopper changed the cart meanwhile
        var missing = missingFrom(c);
        if (!missing.length) { dropSafetyCopy(); return false; }
        restoring = true;
        setTimeout(function () { restoring = false; }, 15000);
        dbg('putting back ' + missing.length + ' line(s) after an interrupted sort');
        // Empty cart: put everything back in one request, in checkout order (bags first, gifts last; each add goes on
        // top, so reversed). Anything else in the cart: add only the missing bags, the usual sort does the rest.
        var put = c.items.length || !copy.all ? addOneByOne(missing.slice().reverse())
          : postJSON('/cart/add.js', { items: copy.all.slice().reverse() }).then(function (r) {
            if (!r.ok) return addOneByOne(missing.slice().reverse());
          });
        return put.then(getCart).then(function (now) {
          // Remember the bags' order as it was, as rebuildCart does.
          var seq = { __next: 1 };
          orderLike(now.items, copy.items).forEach(function (it) { seq[it.key] = seq.__next; seq.__next++; });
          writeSeq(seq);
          if (missingFrom(now).length === copy.items.length) return false; // nothing could be added: keep the copy
          dropSafetyCopy();
          var restore = {};
          if (copy.note && !now.note) restore.note = copy.note;
          if (Object.keys(copy.attributes).length && !Object.keys(now.attributes || {}).length) restore.attributes = copy.attributes;
          if (copy.codes.length && !(now.discount_codes || []).length) restore.discount = copy.codes.join(',');
          return Object.keys(restore).length ? postJSON('/cart/update.js', restore).then(function () { return true; }) : true;
        });
      })
      .catch(function (err) { console.warn('[free-product] restore failed', err); return false; })
      .then(function (changed) {
        busy = false;
        cartDirty = true;
        if (changed) refreshCartUI();
      });
  }

  function rebuildCart(cart, wanted) {
    saveSafetyCopy({ items: wanted, note: cart.note, attributes: cart.attributes, discount_codes: cart.discount_codes });
    var addList = wanted.slice().reverse().map(lineToItem);
    var keep = {
      note: cart.note || '',
      attributes: cart.attributes || {},
      codes: (cart.discount_codes || []).map(function (c) { return c.code; }).filter(Boolean)
    };
    return postJSON('/cart/clear.js', {})
      .then(function (r) {
        if (!r.ok) throw new Error('clear failed ' + r.status);
        return postJSON('/cart/add.js', { items: addList });
      })
      .then(function (r) {
        return getCart().then(function (c) {
          if (r.ok && sameKeys(c.items, wanted)) return c;
          // One-request add failed or came back in another order: add one line at a time instead.
          dbg('batch re-add not in order (ok=' + r.ok + '), re-adding one by one');
          return postJSON('/cart/clear.js', {}).then(function () { return addOneByOne(addList); }).then(getCart);
        });
      })
      .then(function (c) {
        var restore = {};
        if ((c.note || '') !== keep.note) restore.note = keep.note;
        if (JSON.stringify(c.attributes || {}) !== JSON.stringify(keep.attributes)) restore.attributes = keep.attributes;
        var nowCodes = (c.discount_codes || []).map(function (d) { return d.code; }).filter(Boolean);
        if (keep.codes.length && keep.codes.join(',') !== nowCodes.join(',')) restore.discount = keep.codes.join(',');
        if (!Object.keys(restore).length) return c;
        return postJSON('/cart/update.js', restore).then(getCart);
      })
      .then(function (c) {
        // Remember the final order, so the next checkout does not sort again.
        var seq = { __next: 1 };
        c.items.forEach(function (it) {
          if (!isGiftItem(it)) { seq[it.key] = seq.__next; seq.__next++; }
        });
        writeSeq(seq);
        if (c.items.length) dropSafetyCopy();
        return c;
      })
      .catch(function (err) {
        console.warn('[free-product] cart re-order failed', err);
        // The cart may have been cleared: make sure nothing is lost before checkout opens.
        // If these requests fail too (page closing, no connection), the safety copy stays for the next page.
        return getCart().then(function (c) {
          if (c && c.items && c.items.length) { dropSafetyCopy(); return c; }
          return addOneByOne(addList).then(getCart).then(function (now) {
            if (now && now.items && now.items.length) dropSafetyCopy();
            return now;
          });
        });
      });
  }

  var preparing = null;
  function prepareCheckout() {
    startQuiet(); // checkout is about to open
    if (preparing) return preparing;
    // Fast path: the cart has settled (no write since the last read, freebie sync done) and is already in
    // checkout order (the background sort usually did it), so checkout opens straight away.
    if (!busy && !queued && !cartDirty && pendingWrites === 0 && lastCart && lastCart.items &&
        (lastCart.items.length < 2 || sameKeys(lastCart.items, orderedForCheckout(lastCart, readSeq())))) {
      dbg("checkout: cart already in order, no wait");
      return Promise.resolve();
    }
    preparing = waitIdle()
      .then(function () {
        busy = true;
        return getCart()
          .then(function (cart) {
            var change = applyRules(cart); // gifts in before sorting
            return change ? change.then(getCart) : cart;
          })
          .then(function (cart) {
            if (!cart || !cart.items || cart.items.length < 2) return;
            var wanted = orderedForCheckout(cart, readSeq());
            if (sameKeys(cart.items, wanted)) { dbg('checkout order already right'); return; }
            dbg('re-ordering cart for checkout');
            return rebuildCart(cart, wanted).then(function () { refreshCartUI(); });
          });
      })
      .catch(function (err) { console.warn('[free-product] prepare checkout failed', err); })
      .then(function () {
        busy = false;
        preparing = null;
        if (queued) { queued = false; sync(); }
      });
    return preparing;
  }

  // --- Quiet while GoKwik opens (2026-12-07) ---
  // From the moment Buy Now / checkout starts until the GoKwik pop-up is closed, this file sends nothing in the
  // background (no cart re-reads, drawer or header refreshes, sorting), so GoKwik has the connection to itself on
  // slow mobile data. Whatever was skipped runs once when the pop-up closes. Ends on its own if no pop-up shows
  // within 30 s (e.g. a fallback to the normal checkout) and after 90 s at most.
  var quietSince = 0;
  var quietSeen = false;
  var quietTimer = null;
  var quietMissed = false;
  function isQuiet() { return quietSince > 0; }
  function gkPopupVisible() {
    var frames = document.querySelectorAll('iframe');
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (!/gokwik/i.test(f.src || '')) continue;
      var r = f.getBoundingClientRect();
      if (r.width < 50 || r.height < 50) continue;
      var cs = window.getComputedStyle(f);
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0') return true;
    }
    return false;
  }
  function endQuiet() {
    clearInterval(quietTimer);
    quietTimer = null;
    if (!quietSince) return;
    quietSince = 0;
    dbg('quiet mode off');
    if (quietMissed) {
      quietMissed = false;
      headerTrackerSig = null;
      refreshCartUI();
      sync();
    }
  }
  function startQuiet() {
    quietSince = Date.now();
    quietSeen = false;
    dbg('quiet mode on');
    clearInterval(quietTimer);
    quietTimer = setInterval(function () {
      var visible = false;
      try { visible = gkPopupVisible(); } catch (e) {}
      if (visible) quietSeen = true;
      var age = Date.now() - quietSince;
      if ((quietSeen && !visible) || (!quietSeen && age > 30000) || age > 90000) endQuiet();
    }, 1000);
  }

  // --- Speed-ups (2026-12-07) ---
  // cartDirty: a theme cart write happened since the last cart read, so lastCart may be out of date.
  var cartDirty = true;

  // Background sort: once the cart has settled after a change, put it in checkout order (first paid item added
  // first, gifts last) while the customer is still browsing, so checkout opens without waiting. The cart list is
  // locked (no clicks) for the second or two this takes; checkout waits for it.
  var sortTimer = null;
  function setCartLocked(on) {
    var els = document.querySelectorAll('cart-items');
    for (var i = 0; i < els.length; i++) {
      els[i].classList.toggle('is-processing', on);
      els[i].style.pointerEvents = on ? 'none' : '';
    }
  }
  function scheduleSort() {
    clearTimeout(sortTimer);
    sortTimer = setTimeout(function () {
      if (isQuiet() || busy || queued || preparing || cartDirty || pendingWrites > 0 || !lastCart || !lastCart.items) return;
      if (lastCart.items.length < 2) return;
      var wanted = orderedForCheckout(lastCart, readSeq());
      if (sameKeys(lastCart.items, wanted)) return;
      busy = true;
      setCartLocked(true);
      dbg('background sort');
      rebuildCart(lastCart, wanted)
        .then(function () { return refreshCartUI(); })
        .catch(function (err) { console.warn('[free-product] background sort failed', err); })
        .then(function () {
          setCartLocked(false);
          busy = false;
          if (queued) { queued = false; sync(); }
        });
    }, 1200);
  }

  // Fast Buy Now: one cart read, then (only if the cart had items) one clear, then ONE add that puts the product
  // and the gifts it unlocks straight into checkout order. The price comes from the product data Shopify puts on
  // every product page (ShopifyAnalytics.meta.product). Resolves true when the cart is ready for checkout; false
  // when this path can't be used (no price data, subscription item, add refused) and the caller uses the slower
  // add-then-sort path. If the add is refused after the cart was emptied, the old cart is put back first.
  function formLine(form) {
    var fd = new FormData(form);
    var id = Number(fd.get('id'));
    if (!id) return null;
    var line = { id: id, quantity: parseInt(fd.get('quantity'), 10) || 1 };
    var props = {};
    fd.forEach(function (v, k) {
      var m = /^properties\[(.+)\]$/.exec(k);
      if (m && typeof v === 'string' && v !== '') props[m[1]] = v;
    });
    if (Object.keys(props).length) line.properties = props;
    if (fd.get('selling_plan')) line.selling_plan = Number(fd.get('selling_plan'));
    return line;
  }
  function variantPrice(variantId) {
    try {
      var p = window.ShopifyAnalytics && window.ShopifyAnalytics.meta && window.ShopifyAnalytics.meta.product;
      if (!p || !Array.isArray(p.variants)) return null;
      for (var i = 0; i < p.variants.length; i++) {
        if (Number(p.variants[i].id) === variantId) return { price: Number(p.variants[i].price), productId: Number(p.id) };
      }
    } catch (e) {}
    return null;
  }
  function sameProps(a, b) { return JSON.stringify(a || {}) === JSON.stringify(b || {}); }

  // Adds `items` in order (each goes on top). Everything is added quietly except `counted`, which is sent through the
  // normal fetch so Shopify / pixels record exactly one add to cart for the product being bought.
  // Resolves with the first failed response, or the last one.
  function addWithOneCounted(items, counted) {
    var i = counted ? items.indexOf(counted) : -1;
    if (i === -1) return postJSON('/cart/add.js', { items: items });
    var steps = [];
    if (i > 0) steps.push(function () { return postJSON('/cart/add.js', { items: items.slice(0, i) }); });
    steps.push(function () {
      return fetch('/cart/add.js', {
        method: 'POST',
        headers: mark({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ items: [counted] })
      });
    });
    if (i < items.length - 1) steps.push(function () { return postJSON('/cart/add.js', { items: items.slice(i + 1) }); });
    return steps.reduce(function (chain, step) {
      return chain.then(function (prev) { return prev && !prev.ok ? prev : step(); });
    }, Promise.resolve(null));
  }

  function fastBuyNow(form) {
    var line = form && formLine(form);
    var counted = null;
    var info = line && variantPrice(line.id);
    if (!line || !info || isNaN(info.price) || line.selling_plan) return Promise.resolve(false);
    startQuiet(); // checkout is about to open
    var cart = null;
    var cleared = false;
    return waitIdle()
      .then(function () {
        busy = true;
        clearTimeout(sortTimer);
        // The cart is known to be empty and nothing changed since the last read: skip the read (one round trip less).
        if (!cartDirty && !queued && pendingWrites === 0 && lastCart && lastCart.items && lastCart.items.length === 0) return lastCart;
        return getCart();
      })
      .then(function (c) {
        cart = c;
        var paid = orderedForCheckout(cart, readSeq())
          .filter(function (it) { return !isGiftItem(it); })
          .map(lineToItem);
        var same = null;
        paid.forEach(function (p) {
          if (!same && p.id === line.id && !p.selling_plan && sameProps(p.properties, line.properties)) same = p;
        });
        if (same) same.quantity += line.quantity; else paid.push(line);
        counted = same ? null : line; // the one add that should be tracked
        var t = totals(cart);
        t.total += info.price * line.quantity;
        if (ELIGIBLE_IDS.indexOf(info.productId) !== -1) t.hasEligible = true;
        var gifts = [];
        GIFTS.forEach(function (g) {
          if (!qualifies(g, t)) return;
          var lines = cart.items.filter(function (i) { return giftOf(i) === g; });
          gifts.push(itemFor(chosenVariant(g, lines)));
        });
        var addList = paid.concat(gifts).reverse(); // each add goes on top
        if (cart.items.length) {
          saveSafetyCopy({
            items: orderedForCheckout(cart, readSeq()), note: cart.note, attributes: cart.attributes, discount_codes: cart.discount_codes
          });
        }
        var first = cart.items.length ? postJSON('/cart/clear.js', {}) : Promise.resolve({ ok: true });
        return first.then(function (r) {
          if (!r.ok) throw new Error('clear failed ' + r.status);
          cleared = cart.items.length > 0;
          return addWithOneCounted(addList, counted);
        });
      })
      .then(function (r) {
        if (!r.ok) throw new Error('add failed ' + r.status);
        dropSafetyCopy();
        var restore = {};
        if (cart.note) restore.note = cart.note;
        if (cart.attributes && Object.keys(cart.attributes).length) restore.attributes = cart.attributes;
        var codes = (cart.discount_codes || []).map(function (d) { return d.code; }).filter(Boolean);
        if (codes.length) restore.discount = codes.join(',');
        return Object.keys(restore).length ? postJSON('/cart/update.js', restore) : null;
      })
      .then(function () { return true; })
      .catch(function (err) {
        console.warn('[free-product] fast Buy Now not used', err);
        if (!cleared) return false;
        // The cart was emptied but the add was refused: put the old cart back before the normal Buy Now runs.
        return addOneByOne(cart.items.slice().reverse().map(lineToItem))
          .then(function () { dropSafetyCopy(); return false; }, function () { return false; });
      })
      .then(function (ok) {
        busy = false;
        cartDirty = true;
        if (ok) refreshCartUI(); // drawer and header strip catch up in the background
        if (queued) { queued = false; sync(); } else { setTimeout(sync, 300); }
        return ok;
      });
  }

  // State for assets/cart-checkout-guard.js (it runs even when this file exits early because no gift is configured).
  window.HOKFreeProduct = {
    isBusy: function () { return pendingWrites > 0; },
    isOnlyFree: function () { return onlyFreeLines(lastCart); },
    resync: function () { if (onlyFreeLines(lastCart)) clearFree(); else sync(); },
    prepareCheckout: prepareCheckout,
    buyNow: fastBuyNow,
    endQuiet: endQuiet
  };

  // --- Plain (non-AJAX) <form action="/cart/add"> submit that causes a real page load ---
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (form && form.action && form.action.indexOf('/cart/add') !== -1) {
      try { sessionStorage.setItem('freeProductPendingSync', '1'); } catch (err) {}
    }
  }, true);

  document.addEventListener('DOMContentLoaded', function () {
    updateDrawerEmptyState();
    updateHeaderTracker();
    var drawer = document.getElementById('drawer-cart');
    if (drawer && window.MutationObserver) {
      var mo = new MutationObserver(function () { updateDrawerEmptyState(lastCart); });
      mo.observe(drawer, { childList: true, subtree: true });
    }
    restoreAfterInterrupt().then(sync); // HOK 2026-12-20: put the bag back if the last page closed mid-sort
    try {
      if (sessionStorage.getItem('freeProductPendingSync')) {
        sessionStorage.removeItem('freeProductPendingSync');
        sync();
      }
    } catch (e) {}
  });

  ['cart:updated', 'cart:refresh', 'cart:build', 'CartUpdate'].forEach(function (evt) {
    document.addEventListener(evt, function () { sync(); });
  });
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) {
      headerTrackerSig = null;
      sync();
    }
  });

  // Backstop: other scripts may overwrite fetch/XHR after this file runs, so re-check periodically
  // (skipped while the tab is hidden).
  setInterval(function () { if (!document.hidden) sync(); }, 8000);
})();
