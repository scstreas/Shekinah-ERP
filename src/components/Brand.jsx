import { Clock3 } from 'lucide-react'

export function SchoolBrand() {
  return (
    <div className="school-brand">
      <img className="school-logo" src="/shekinah-logo.png" width="900" height="346" alt="Shekinah Christian School" />
    </div>
  )
}

function ClockIllustration() {
  return (
    <svg className="clock-illustration" viewBox="0 0 500 285" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="dial-fill">
          <stop stopColor="#2c4268" />
          <stop offset="1" stopColor="#1d2d47" />
        </radialGradient>
        <linearGradient id="orbit-line" x1="58" y1="198" x2="466" y2="97" gradientUnits="userSpaceOnUse">
          <stop stopColor="#f47b4f" stopOpacity=".14" />
          <stop offset=".54" stopColor="#f47b4f" stopOpacity=".7" />
          <stop offset="1" stopColor="#f47b4f" stopOpacity=".23" />
        </linearGradient>
      </defs>
      <path d="M36 145h433M250 13v259" stroke="#a3b5d4" strokeOpacity=".22" strokeDasharray="2 6" />
      <circle cx="250" cy="145" r="122" stroke="#a3b5d4" strokeOpacity=".18" />
      <circle cx="250" cy="145" r="106" stroke="#a3b5d4" strokeOpacity=".29" />
      <ellipse cx="250" cy="146" rx="203" ry="61" transform="rotate(-17 250 146)" stroke="url(#orbit-line)" />
      <ellipse cx="250" cy="145" rx="166" ry="77" transform="rotate(18 250 145)" stroke="#a9bbdb" strokeOpacity=".22" strokeDasharray="2 5" />
      <circle cx="250" cy="145" r="87" fill="url(#dial-fill)" stroke="#f15a25" strokeOpacity=".76" />
      <circle cx="250" cy="145" r="77" stroke="#9fb2d3" strokeOpacity=".25" />
      {Array.from({ length: 12 }, (_, index) => (
        <path
          key={index}
          d={index % 3 === 0 ? 'M250 75v9' : 'M250 75v4'}
          transform={`rotate(${index * 30} 250 145)`}
          stroke={index % 3 === 0 ? '#f47b4f' : '#a1b3d3'}
          strokeOpacity={index % 3 === 0 ? '.85' : '.55'}
          strokeLinecap="round"
        />
      ))}
      <path d="m223 120 27 25 42-35" stroke="#f47b4f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m250 145 23 27" stroke="#8fa4c8" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="250" cy="145" r="4.5" fill="#f47b4f" />
      <path d="M73 58v18m-9-9h18M429 211v18m-9-9h18" stroke="#f47b4f" strokeOpacity=".74" />
      <path d="M73 61v12m-6-6h12" stroke="#f47b4f" strokeWidth="1.4" />
      <circle cx="103" cy="181" r="4" fill="#f47b4f" />
      <circle cx="409" cy="89" r="3" fill="#f47b4f" />
      <circle cx="143" cy="145" r="2.5" fill="#8fa4c8" />
      <circle cx="357" cy="145" r="2.5" fill="#8fa4c8" />
      <circle cx="250" cy="23" r="2" fill="#a3b5d4" />
      <circle cx="250" cy="267" r="2" fill="#a3b5d4" />
      <path d="M49 246h21l15-15h31m267-179h30l15-15h20" stroke="#a3b5d4" strokeOpacity=".28" />
      <circle cx="49" cy="246" r="2" fill="#a3b5d4" fillOpacity=".6" />
      <circle cx="448" cy="37" r="2" fill="#a3b5d4" fillOpacity=".6" />
    </svg>
  )
}

export function BrandPanel() {
  return (
    <section className="brand-panel" aria-label="Shekinah Christian School ERP System">
      <SchoolBrand />
      <div className="brand-copy">
        <p className="eyebrow brand-eyebrow">Faculty &amp; Staff</p>
        <p className="brand-title">ERP<br /><em>System</em></p>
      </div>
      <ClockIllustration />
      <div className="brand-footer"><Clock3 size={15} aria-hidden="true" /> Staff timekeeping<span /></div>
    </section>
  )
}
