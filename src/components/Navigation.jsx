import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { trackSearchHomesClick } from '@/lib/tracking';
import { SUBPAGE_NAV_ITEMS } from '@/lib/navItems';
import {
  NAV_CLASSES,
  NAV_RU_LINK_STYLE,
  NAV_BRAND_NAME,
  NAV_BRAND_TAGLINE,
  NAV_RU_HREF,
  NAV_RU_LABEL,
  NAV_PHONE_HREF,
  NAV_MENU_ID,
  NAV_MENU_LABEL,
  NAV_MENU_ICON_CLOSED,
  NAV_MENU_ICON_OPEN,
  navItemHref,
  navItemLabel,
} from '@/lib/blogPostMarkup';

// Class strings, labels and hrefs come from src/lib/blogPostMarkup.js, which
// also renders a static copy of this bar into the raw HTML of every blog
// article (tools/seo-prerender.js). Change them there, not here, so the
// static copy and this component stay identical. The static copy is this
// component's first render: menu closed.
export default function Navigation() {
  const [menuOpen, setMenuOpen] = useState(false);
  const navRef = useRef(null);
  const menuButtonRef = useRef(null);
  const location = useLocation();

  // Close on route change (including hash-only changes like /#home-value).
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, location.hash]);

  // While open: Escape closes and returns focus to the button; a tap or click
  // anywhere outside the bar closes.
  useEffect(() => {
    if (!menuOpen) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        if (menuButtonRef.current) menuButtonRef.current.focus();
      }
    }
    function onPointerDown(e) {
      if (navRef.current && !navRef.current.contains(e.target)) setMenuOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [menuOpen]);

  // Every SUBPAGE_NAV_ITEMS `sectionId` item resolves unconditionally to
  // "/#id" — this component is never rendered on the homepage itself (see
  // navItems.js's header comment), so there's no in-page/cross-page branch
  // to make, unlike StickyNavigation. Desktop row and mobile panel render the
  // same items with the same tracking; only the class differs.
  function renderNavItem(item, className, onNavigate) {
    if (item.external) {
      return (
        <a
          key={item.label}
          href={navItemHref(item)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            trackSearchHomesClick('nav_subpage');
            if (onNavigate) onNavigate();
          }}
          className={className}
        >
          {navItemLabel(item)}
        </a>
      );
    }
    return (
      <Link key={item.label} to={navItemHref(item)} className={className} onClick={onNavigate}>
        {navItemLabel(item)}
      </Link>
    );
  }

  const closeMenu = () => setMenuOpen(false);

  return (
    <nav ref={navRef} className={NAV_CLASSES.nav}>
      <div className={NAV_CLASSES.inner}>
        <div className={NAV_CLASSES.row}>
          <Link to="/" className={NAV_CLASSES.brandLink}>
            <div className={NAV_CLASSES.brandName}>{NAV_BRAND_NAME}</div>
            <p className={NAV_CLASSES.brandTagline}>{NAV_BRAND_TAGLINE}</p>
          </Link>

          <div className={NAV_CLASSES.links}>
            {SUBPAGE_NAV_ITEMS.map((item) => renderNavItem(item, NAV_CLASSES.link))}
          </div>

          <div className={NAV_CLASSES.actions}>
            <Link
              to={NAV_RU_HREF}
              style={NAV_RU_LINK_STYLE}
              className={NAV_CLASSES.ruLink}
            >
              {NAV_RU_LABEL}
            </Link>

            <a href={NAV_PHONE_HREF} className={NAV_CLASSES.callLink}>
              <Button tabIndex={-1} className={NAV_CLASSES.callButton}>
                <span className={NAV_CLASSES.callLabelWide}>Inquire Now</span>
                <span className={NAV_CLASSES.callLabelNarrow}>Call</span>
              </Button>
            </a>

            <button
              ref={menuButtonRef}
              type="button"
              className={NAV_CLASSES.menuButton}
              aria-label={NAV_MENU_LABEL}
              aria-expanded={menuOpen}
              aria-controls={NAV_MENU_ID}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? NAV_MENU_ICON_OPEN : NAV_MENU_ICON_CLOSED}
            </button>
          </div>
        </div>
      </div>

      <div id={NAV_MENU_ID} className={NAV_CLASSES.menuPanel} hidden={!menuOpen}>
        <div className={NAV_CLASSES.menuList}>
          {SUBPAGE_NAV_ITEMS.map((item) => renderNavItem(item, NAV_CLASSES.menuLink, closeMenu))}
        </div>
      </div>
    </nav>
  );
}
