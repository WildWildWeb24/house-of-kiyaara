/* HOK: Shop by video (sections/shop-by-video.liquid) */
(() => {
  const root = document.querySelector('[data-shop-video]');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = '1';

  const posts = [...root.querySelectorAll('[data-post]')];
  if (!posts.length) return;

  const pop = root.querySelector('[data-pop]');
  const shareBox = root.querySelector('[data-share-box]');
  document.body.append(pop); // on top of the header, below the cart drawer
  const el = (name) => pop.querySelector(`[data-pop-${name}]`);
  const isDesktop = () => innerWidth >= 768;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || navigator.connection?.saveData;
  const track = (event, post) => {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event, video_product: post.title, video_product_id: post.id });
  };
  const soundIcon = (off) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="${off ? 'M17 9l5 6M22 9l-5 6' : 'M16.5 8.5a5 5 0 0 1 0 7M19 6a9 9 0 0 1 0 12'}"/></svg>`;

  /* ---------- Feed: the row nearest the middle of the screen plays ---------- */
  const video = (post) => post.querySelector('video');
  const play = (post) => post.querySelector('[data-sv-open]');
  const visible = new Set();
  let feedSound = false;
  let soundPost = null; // on computers three videos play together, so only this one has sound
  let popOpen = false;

  const quiet = (post) => !feedSound || (isDesktop() && post !== soundPost);
  const paintSound = () => posts.forEach((post) => {
    const button = post.querySelector('[data-mute]');
    const off = quiet(post);
    button.setAttribute('aria-label', off ? 'Unmute video' : 'Mute video');
    button.firstElementChild.innerHTML = soundIcon(off);
  });

  const start = (post) => {
    const v = video(post);
    if (!v.src) v.src = post.dataset.video;
    v.muted = quiet(post);
    if (!v.paused) return;
    v.play().then(() => {
      play(post).classList.add('is-on');
      play(post).classList.remove('is-blocked');
    }).catch((error) => {
      if (error.name !== 'NotAllowedError') return;
      if (!v.muted) { feedSound = false; paintSound(); start(post); } else play(post).classList.add('is-blocked');
    });
  };

  const choose = () => {
    let wanted = [];
    if (!popOpen && !calm && !document.hidden) {
      const distance = (post) => {
        const r = play(post).getBoundingClientRect();
        return Math.abs(r.top + r.height / 2 - innerHeight / 2);
      };
      const all = [...visible].map((post) => [post, distance(post)]);
      const best = Math.min(...all.map((x) => x[1]));
      wanted = all.filter((x) => x[1] - best < 4).map((x) => x[0]);
    }
    posts.forEach((post) => (wanted.includes(post) ? start(post) : video(post).pause()));
  };
  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(choose, 90); };

  const watcher = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      const post = e.target.closest('[data-post]');
      if (e.intersectionRatio >= 0.5) visible.add(post); else visible.delete(post);
    });
    later();
  }, { threshold: [0, 0.5] });
  posts.forEach((post) => {
    watcher.observe(play(post));
    if (calm) play(post).classList.add('is-blocked');
  });
  addEventListener('scroll', later, { passive: true });
  addEventListener('resize', () => { paintSound(); later(); });
  document.addEventListener('visibilitychange', later);
  paintSound();

  /* ---------- Likes: kept on this device only ---------- */
  let likes = [];
  try { likes = JSON.parse(localStorage.getItem('hokVideoLikes')) || []; } catch (e) { /* private mode */ }
  const paintLikes = () => posts.forEach((post) => post.querySelector('[data-like]').setAttribute('aria-pressed', likes.includes(post.dataset.id)));
  paintLikes();

  /* ---------- Share: the phone's own menu, or a small sheet ---------- */
  const share = async (post) => {
    const url = new URL(post.dataset.url, location.origin).href;
    const title = post.dataset.title;
    track('shop_video_share', { title, id: post.dataset.id });
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    shareBox.querySelector('[data-share-title]').textContent = `Share ${title}`;
    shareBox.querySelector('[data-share-link]').value = url;
    shareBox.querySelector('[data-share-copy]').textContent = 'Copy link';
    shareBox.querySelector('[data-share-wa]').href = `https://wa.me/?text=${encodeURIComponent(`${title} ${url}`)}`;
    shareBox.showModal();
  };
  shareBox.addEventListener('click', async (e) => {
    if (e.target === shareBox || e.target.closest('[data-share-close]')) shareBox.close();
    const copy = e.target.closest('[data-share-copy]');
    if (!copy) return;
    const input = shareBox.querySelector('[data-share-link]');
    let done = true;
    try { await navigator.clipboard.writeText(input.value); } catch (err) { input.select(); done = document.execCommand('copy'); }
    copy.textContent = done ? 'Link copied' : 'Copy the link above';
  });

  root.addEventListener('click', (e) => {
    const post = e.target.closest('[data-post]');
    if (!post) return;
    const info = { title: post.dataset.title, id: post.dataset.id };
    if (e.target.closest('[data-sv-open]')) {
      if (isDesktop() && root.dataset.desktopPop === 'false') { track('shop_video_view_product', info); location.href = post.dataset.url; }
      else openPop(posts.indexOf(post));
    }
    else if (e.target.closest('[data-mute]')) { feedSound = quiet(post); soundPost = post; paintSound(); choose(); }
    else if (e.target.closest('[data-share]')) share(post);
    else if (e.target.closest('[data-view]')) track('shop_video_view_product', info);
    else if (e.target.closest('[data-add]')) track('shop_video_add_to_cart', info);
    else if (e.target.closest('[data-like]')) {
      const id = post.dataset.id;
      likes = likes.includes(id) ? likes.filter((x) => x !== id) : [...likes, id];
      paintLikes();
      try { localStorage.setItem('hokVideoLikes', JSON.stringify(likes)); } catch (err) { /* private mode */ }
    }
  });

  /* ---------- Pop-up ---------- */
  const big = el('video');
  const pages = new Map();
  let index = 0;          // place in the feed
  let current = {};       // product shown now (can be another colour)
  let scrollTop = 0;
  let opener = null;
  let wantSound = true;
  let request = 0;

  /* The product page itself, fetched when a video is opened. Its sections are placed in the pop-up as they are. */
  const load = (url) => {
    const path = url.split('?')[0];
    if (!pages.has(path)) {
      pages.set(path, fetch(path)
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); })
        .then((html) => {
          const page = new DOMParser().parseFromString(html, 'text/html');
          if (!page.querySelector('main .section--main-product')) throw new Error('No product');
          return page;
        })
        .catch((error) => { pages.delete(path); throw error; }));
    }
    return pages.get(path);
  };

  const path = (address) => new URL(address, location.origin).pathname;
  const addStyle = (link) => new Promise((done) => {
    if ([...document.querySelectorAll('link[rel=stylesheet]')].some((l) => path(l.href) === path(link.getAttribute('href')))) return done();
    const copy = document.createElement('link');
    copy.rel = 'stylesheet';
    copy.href = link.getAttribute('href');
    copy.onload = copy.onerror = done;
    document.head.append(copy);
    setTimeout(done, 2000);
  });

  // Scripts in fetched HTML do not run by themselves. Each one is run once per page view.
  const ran = new Set([...document.scripts].map((s) => (s.src ? path(s.src) : s.textContent.trim())));
  const runScript = (script) => {
    if (script.type && !/javascript|module/.test(script.type)) return; // data, not code
    const src = script.getAttribute('src');
    const key = src ? path(src) : script.textContent.trim();
    if (!key || ran.has(key) || key.includes('Woolman_Product_History')) return; // the last one reads the page address
    ran.add(key);
    const copy = document.createElement('script');
    [...script.attributes].forEach((a) => copy.setAttribute(a.name, a.value));
    copy.textContent = script.textContent;
    document.head.append(copy);
  };

  // Judge.me looks for its reviews box only at page load, so its loader is run again for each bag
  const startReviews = () => {
    const loader = [...document.scripts].find((s) => /judgeme.*\/loader\.js/.test(s.src));
    if (!loader || !window.jdgm || !el('product').querySelector('#judgeme_product_reviews')) return;
    window.jdgm._loaderExecuted = false;
    const copy = document.createElement('script');
    copy.src = loader.src;
    copy.onload = () => copy.remove();
    document.body.append(copy);
  };

  const mount = async (page) => {
    const sections = [...page.querySelectorAll('main > .shopify-section')].filter((s) => !s.matches('.section--product-recommendations'));
    await Promise.all([...page.querySelectorAll('head link[rel=stylesheet][href*="/assets/template-product"], head link[rel=stylesheet][href*="/assets/component-product"]'),
      ...sections.flatMap((s) => [...s.querySelectorAll('link[rel=stylesheet]')])].map(addStyle));
    return () => {
      const copies = sections.map((s) => document.importNode(s, true));
      copies.forEach((s) => {
        s.classList.add('section-anim-in', 'section-in-view');
        s.querySelectorAll('.product-actions-bar, .media-area, link[rel=stylesheet], script:not([type*=json])').forEach((n) => n.remove());
        s.querySelectorAll('h1').forEach((h) => { h.setAttribute('role', 'heading'); h.setAttribute('aria-level', '2'); });
      });
      el('product').replaceChildren(...copies);
      sections.forEach((s) => s.querySelectorAll('script').forEach(runScript));
      page.querySelectorAll('script[src*="portable-wallets"]').forEach(runScript); // Buy it now
      if (typeof LazyVideoPosters !== 'undefined') { new LazyVideoPosters(); new AutoplayVideosObserver(); }
      startReviews();
    };
  };

  const paintPopSound = () => {
    el('sound').innerHTML = soundIcon(big.muted);
    el('sound').setAttribute('aria-label', big.muted ? 'Turn sound on' : 'Turn sound off');
  };

  const setVideo = (src, cover) => {
    el('frame').classList.remove('is-on');
    el('cover').src = cover;
    big.pause();
    current.video = src;
    el('sound').hidden = !src;
    if (!src) { big.removeAttribute('src'); big.load(); return; }
    big.muted = !wantSound;
    big.src = src;
    big.play().catch((e) => {
      if (e.name !== 'NotAllowedError') return;
      big.muted = true;
      paintPopSound();
      big.play().catch(() => {});
    });
    paintPopSound();
  };
  big.addEventListener('playing', () => el('frame').classList.add('is-on'));

  const fill = async (url, colour) => {
    const id = ++request;
    const box = el('product');
    el('body').scrollTop = 0;
    if (colour) box.classList.add('is-loading');
    else {
      const wait = document.createElement('div');
      wait.className = 'shop-video-pop__wait';
      wait.append(Object.assign(document.createElement('strong'), { textContent: current.title }));
      box.replaceChildren(wait);
    }
    try {
      const page = await load(url);
      const place = await mount(page);
      if (id !== request || !popOpen) return;
      if (colour) {
        // Another colour: its own video if it has one on this page, else its main photo
        const post = posts.find((x) => path(x.dataset.url) === path(url));
        const photo = page.querySelector('.media-area img');
        current = { title: page.querySelector('main h1')?.textContent.trim(), id: page.querySelector('product-buy-bar')?.dataset.product };
        pop.setAttribute('aria-label', current.title);
        setVideo(post?.dataset.video || '', post?.dataset.cover || photo?.getAttribute('src') || '');
      }
      place();
      if (colour) el('close').focus({ preventScroll: true });
    } catch (error) {
      if (id === request) location.href = url; // could not load: open the product page instead
    } finally {
      if (id === request) box.classList.remove('is-loading');
    }
  };

  const show = (i) => {
    index = i;
    const { url, title, video: src, cover, id } = posts[i].dataset;
    current = { title, id };
    el('pos').textContent = `${i + 1} of ${posts.length}`;
    el('prev').disabled = i === 0;
    el('next').disabled = i === posts.length - 1;
    pop.setAttribute('aria-label', title);
    setVideo(src, cover);
    fill(url);
    track('shop_video_open', current);
  };
  const move = (step) => { const i = index + step; if (posts[i]) { el('hint').classList.add('is-off'); show(i); } };

  function openPop(i) {
    opener = document.activeElement;
    scrollTop = scrollY;
    popOpen = true;
    choose();
    document.body.style.top = `-${scrollTop}px`;
    document.body.classList.add('shop-video-lock');
    pop.hidden = false;
    wantSound = true;
    show(i);
    el('hint').classList.remove('is-off');
    setTimeout(() => el('hint').classList.add('is-off'), 3000);
    el('close').focus({ preventScroll: true });
  }
  const closePop = () => {
    popOpen = false;
    request++;
    big.pause();
    pop.hidden = true;
    document.body.classList.remove('shop-video-lock');
    document.body.style.top = '';
    scrollTo({ top: scrollTop, behavior: 'instant' });
    opener?.focus({ preventScroll: true });
    later();
  };

  pop.addEventListener('click', (e) => {
    if (e.target === pop || e.target.closest('[data-pop-close]')) closePop();
    else if (e.target.closest('[data-pop-prev]')) move(-1);
    else if (e.target.closest('[data-pop-next]')) move(1);
    else if (e.target.closest('[data-pop-sound]')) { big.muted = !big.muted; wantSound = !big.muted; paintPopSound(); }
    const colour = e.target.closest('.the-siblings a');
    if (colour) {
      e.preventDefault();
      if (!colour.classList.contains('current-product')) fill(colour.getAttribute('href'), true);
      return;
    }
    // The theme connects its drawer and gallery buttons at page load, so the ones placed here are connected now
    const theme = window.Woolman?.ModalsAndDrawers;
    const opens = e.target.closest('button[data-open]');
    const closes = e.target.closest('[data-close], [data-overlay]');
    if (theme && opens) {
      const [target, slide] = opens.dataset.open.split('?slide=');
      theme.showModalOrDrawer(target.split('?')[0], parseInt(slide, 10), opens.dataset.open.split('?scroll=')[1]);
    } else if (theme && closes) theme.closeModalOrDrawerOrDrawerFromEvent({ preventDefault() {}, currentTarget: closes });
  });
  pop.addEventListener('submit', (e) => {
    if (e.target.closest('product-form')) track('shop_video_add_to_cart', current);
  });
  const themeLayer = () => pop.querySelector('.drawer.is-open, .modal.is-open');
  // The video waits while a tab or the gallery is open on top of it
  let layerOpen = false;
  new MutationObserver(() => {
    const open = !!themeLayer();
    if (open === layerOpen) return;
    layerOpen = open;
    if (open) big.pause();
    else if (popOpen && current.video && !pop.classList.contains('is-behind')) big.play().catch(() => {});
  }).observe(el('product'), { attributes: true, attributeFilter: ['class'], subtree: true });

  let x = 0;
  let y = 0;
  const frame = el('frame');
  frame.addEventListener('dragstart', (e) => e.preventDefault());
  frame.addEventListener('pointerdown', (e) => { x = e.clientX; y = e.clientY; });
  frame.addEventListener('pointerup', (e) => {
    const dx = e.clientX - x;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - y) * 1.4) move(dx < 0 ? 1 : -1);
  });

  // Sound goes off once the shopper scrolls past the video
  new IntersectionObserver(([e]) => {
    if (!popOpen) return;
    const away = e.intersectionRatio < 0.4;
    big.muted = away || !wantSound;
    el('sound').hidden = away || !current.video;
    paintPopSound();
  }, { root: el('body'), threshold: [0, 0.4, 1] }).observe(frame);

  // The cart drawer lives inside the site header, so the pop-up steps behind it while the cart is open
  const drawer = document.getElementById('drawer-cart');
  if (drawer) {
    new MutationObserver(() => {
      const open = drawer.classList.contains('is-open');
      if (open === pop.classList.contains('is-behind')) return;
      pop.classList.toggle('is-behind', open);
      if (!popOpen) return;
      if (open) big.pause();
      else {
        if (current.video) big.play().catch(() => {});
        el('close').focus({ preventScroll: true });
      }
    }).observe(drawer, { attributes: true, attributeFilter: ['class'] });
  }

  pop.addEventListener('keydown', (e) => {
    if (themeLayer()) return; // the theme handles keys in its own drawers
    if (e.key === 'Escape') { e.stopPropagation(); closePop(); }
    if (e.key === 'ArrowRight' && !e.target.closest('input, .gridy-slider')) move(1);
    if (e.key === 'ArrowLeft' && !e.target.closest('input, .gridy-slider')) move(-1);
    if (e.key !== 'Tab') return;
    const items = [...pop.querySelectorAll('button:not(:disabled), a[href], [tabindex="0"]')].filter((b) => b.getClientRects().length);
    const [first, last] = [items[0], items[items.length - 1]];
    if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
    else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
  });
})();
