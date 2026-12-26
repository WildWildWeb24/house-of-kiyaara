/* HOK: Shop by video (sections/shop-by-video.liquid) */
(() => {
  const root = document.querySelector('[data-shop-video]');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = '1';

  const posts = [...root.querySelectorAll('[data-post]')];
  if (!posts.length) return;

  const shareBox = root.querySelector('[data-share-box]');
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
    if (!calm && !document.hidden) {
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
  addEventListener('pageshow', later); // coming back from a product page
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
    if (e.target.closest('[data-sv-open], [data-view]')) {
      track('shop_video_open', info);
      try { sessionStorage.setItem('hokShopVideoPage', location.pathname + location.search); sessionStorage.setItem('hokShopVideoY', scrollY); } catch (err) { /* private mode */ }
    }
    else if (e.target.closest('[data-mute]')) { feedSound = quiet(post); soundPost = post; paintSound(); choose(); }
    else if (e.target.closest('[data-share]')) share(post);
    else if (e.target.closest('[data-add]')) track('shop_video_add_to_cart', info);
    else if (e.target.closest('[data-like]')) {
      const id = post.dataset.id;
      likes = likes.includes(id) ? likes.filter((x) => x !== id) : [...likes, id];
      paintLikes();
      try { localStorage.setItem('hokVideoLikes', JSON.stringify(likes)); } catch (err) { /* private mode */ }
    }
  });

  /* ---------- "Back to videos" after changing colour: return to the same place ---------- */
  try {
    if (sessionStorage.getItem('hokShopVideoReturn')) {
      sessionStorage.removeItem('hokShopVideoReturn');
      scrollTo({ top: Number(sessionStorage.getItem('hokShopVideoY')) || 0, behavior: 'instant' });
    }
  } catch (e) { /* private mode */ }
})();
