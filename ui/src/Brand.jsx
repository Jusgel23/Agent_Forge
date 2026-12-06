// Agent Forge mark: an anvil with a spark, stroked in the accent gradient.

export default function Brand() {
  return (
    <div className="brand">
      <svg className="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="forge-gradient" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#e040fb" />
            <stop offset="0.5" stopColor="#8b5cf6" />
            <stop offset="1" stopColor="#2dd4bf" />
          </linearGradient>
        </defs>
        {/* spark */}
        <path d="M17 2.5 L18.6 7 L23 8.6 L18.6 10.2 L17 14.7 L15.4 10.2 L11 8.6 L15.4 7 Z" fill="url(#forge-gradient)" />
        {/* anvil: face, waist, base */}
        <path d="M4 16.5 H25 C25 19.5 22.5 21 19.5 21 H17.5 L19 25.5 H22.5 V28.5 H9.5 V25.5 H13 L14.5 21 H11.5 C7.5 21 4.5 19.5 4 16.5 Z"
              stroke="url(#forge-gradient)" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M25 16.5 L29 15" stroke="url(#forge-gradient)" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      <div>
        <div className="brand-name">Agent <span className="gradient-text">Forge</span></div>
        <div className="brand-tag">Agents that build agents</div>
      </div>
    </div>
  );
}
