const JOMO_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><defs><linearGradient id="g" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#16a34a"/><stop offset="100%" stop-color="#0e7490"/></linearGradient></defs><rect x="1.5" y="1.5" width="29" height="29" rx="8" fill="url(#g)"/><path d="M7.5 11.5V7.5H11.5" stroke="#ffffff" stroke-opacity="0.58" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.5 9.5H21.2V18.4C21.2 21.9 18.8 24 15.1 24C12.7 24 10.9 22.8 10 21.1" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="23.8" cy="23.2" r="1.7" fill="#a7f3d0"/></svg>`;

export const JOMO_FAVICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(JOMO_FAVICON_SVG)}`;

export function JomoLogo({ size = 26 }: { size?: number }) {
  return (
    <svg
      class="jomo-logo"
      data-brand-logo="jomo"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="jomo-logo-grad"
          x1="2"
          y1="2"
          x2="30"
          y2="30"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" class="jomo-logo-stop-start" stop-color="#16a34a" />
          <stop offset="100%" class="jomo-logo-stop-end" stop-color="#0e7490" />
        </linearGradient>
      </defs>
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="8"
        fill="url(#jomo-logo-grad)"
        class="jomo-logo-bg"
      />
      <path
        d="M7.5 11.5V7.5H11.5"
        stroke="currentColor"
        stroke-opacity="0.58"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="jomo-logo-bracket"
      />
      <path
        d="M16.5 9.5H21.2V18.4C21.2 21.9 18.8 24 15.1 24C12.7 24 10.9 22.8 10 21.1"
        stroke="currentColor"
        stroke-width="3.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="jomo-logo-j"
      />
      <circle cx="23.8" cy="23.2" r="1.7" class="jomo-logo-dot" />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

export function SunIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

export function MoonIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}
