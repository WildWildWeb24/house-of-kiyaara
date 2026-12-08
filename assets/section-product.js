if (!customElements.get('product-buy-bar')) {
  class ProductBuyBar extends HTMLElement {
    connectedCallback() {
      // Sticky add-to-cart bar is always visible on the PDP (no scroll trigger).
      this.classList.add("show");

      // Expose the bar's height so the footer can keep its content clear of it.
      const setHeight = () =>
        document.documentElement.style.setProperty("--product-buy-bar-height", this.offsetHeight + "px");
      if ("ResizeObserver" in window) {
        if (!this._heightObserver) this._heightObserver = new ResizeObserver(setHeight);
        this._heightObserver.observe(this);
      } else {
        window.addEventListener("load", setHeight);
      }
    }
  }
  customElements.define('product-buy-bar', ProductBuyBar);
}
