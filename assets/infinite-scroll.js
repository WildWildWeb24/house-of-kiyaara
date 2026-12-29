// Redirect page to start one page one if infinite scroll in use.
(() => {
  const currentUrl = new URL(window.location.href);
  const searchParams = new URLSearchParams(currentUrl.search);

  if (searchParams.has('page') && parseInt(searchParams.get('page')) >= 2) {
    searchParams.delete('page');
    const newUrl = `${currentUrl.origin}${currentUrl.pathname}?${searchParams.toString()}`;
    window.location.href = newUrl;
  }
})();

// Infinite scroll for collection product grid and search results grid
// Can be triggered either by observer or button click
class InfiniteScroll extends HTMLElement {
  constructor() {
    super();

    this.button = this.querySelector('button');
    this.button.addEventListener('click', this.fetchNextPage.bind(this));
    this.nextUrl = this.dataset.nextUrl;
    this.isFetching = false; // Flag to track fetch status

    if (this.dataset.triggerType === 'infinite') {
      this.initObserver();
    }
  }

  initObserver() {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          this.fetchNextPage();
        }
      });
    }, { rootMargin: '800px 0px' }); // HOK 2026-12-29: start before the shopper reaches the end

    observer.observe(this);
  }

  async fetchNextPage() {
    if (this.isFetching) return; // Prevent new fetch if a fetch is already in progress

    this.isFetching = true; // Set fetch status to true
    this.button.classList.add('loading');

    fetch(this.nextUrl)
      .then((response) => response.text())
      .then((responseText) => {
        const documentProductGrid = document.getElementById('product-grid-ajax'),
              documentPagination = document.getElementById('pagination-ajax'),
              html = new DOMParser().parseFromString(responseText, 'text/html'),
              fetchProductGrid = html.getElementById('product-grid-ajax'),
              fetchPagination = html.getElementById('pagination-ajax'),
              banners = fetchProductGrid.querySelectorAll('.card--banner');

        banners.forEach(function(banner) {
          fetchProductGrid.removeChild(banner);
        });

        documentProductGrid.insertAdjacentHTML('beforeend', fetchProductGrid.innerHTML);
        documentPagination.innerHTML = fetchPagination.innerHTML;

        // Save the whole collection div for back button usage
        const content = document.getElementById('collection-ajax').innerHTML;
        sessionStorage.setItem('pageContent', content);
        sessionStorage.setItem('pageContentURL', window.location.href);

        this.isFetching = false; // Reset fetch status
        this.button.classList.remove('loading');
      })
      .catch((e) => {
        console.error(e);
        this.isFetching = false; // Reset fetch status on error
        this.button.classList.remove('loading');
      });
  }

  onButtonClick(event) {
    event.preventDefault();
    const previousValue = this.input.value;

    event.target.name === 'plus' ? this.input.stepUp() : this.input.stepDown();
    if (previousValue !== this.input.value) this.input.dispatchEvent(this.changeEvent);
  }
}

customElements.define('infinite-scroll', InfiniteScroll);

// Load content from local storage logic
(() => {
  // Back button detection
  if (performance.navigation.type !== 2) {
    return;
  }

  const contentURL = sessionStorage.getItem('pageContentURL');

  // URL of the content must mach wiht the page
  if (window.location.href !== contentURL) {
    return;
  }

  const content = sessionStorage.getItem('pageContent');
  if (content) {
    document.getElementById('collection-ajax').innerHTML = content;
  }
})();

// HOK 2026-12-29: after the back button, return the shopper to the place they left (the browser alone often starts at the top).
(() => {
  const KEY = 'hokListScroll';
  window.addEventListener('pagehide', () => {
    try { sessionStorage.setItem(KEY, JSON.stringify({ url: window.location.href, y: Math.round(window.scrollY) })); } catch (e) {}
  });

  const nav = performance.getEntriesByType('navigation')[0];
  if (!nav || nav.type !== 'back_forward') return;
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(KEY)); } catch (e) {}
  if (!saved || saved.url !== window.location.href || !(saved.y > 200)) return;

  let touched = false;
  ['touchstart', 'wheel', 'keydown', 'pointerdown'].forEach((type) => {
    window.addEventListener(type, () => { touched = true; }, { once: true, passive: true });
  });
  const restore = () => {
    if (!touched && window.scrollY < 100) window.scrollTo({ top: saved.y, behavior: 'instant' });
  };
  restore();
  window.addEventListener('load', () => setTimeout(restore, 50));
})();
