if (!customElements.get('product-buy-bar')) {
  class ProductBuyBar extends HTMLElement {
    constructor() {
      "use strict";
      super();

      // Sticky add-to-cart bar is always visible on the PDP (no scroll-up / scroll-down trigger).
      const show = () => this.classList.add("show");
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", show);
      } else {
        show();
      }
    }
  }
  customElements.define('product-buy-bar', ProductBuyBar);
}
