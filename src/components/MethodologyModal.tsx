import { X, CheckCircle2, Layers, Compass, ShieldAlert } from 'lucide-react';
import type { CRSInfo } from '../geospatial/types';

interface MethodologyModalProps {
  open: boolean;
  onClose: () => void;
  crs: CRSInfo;
}

export function MethodologyModal({ open, onClose, crs }: MethodologyModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="methodology-title"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-[#2E3942] bg-[#161C21] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#2E3942] px-5 py-3.5">
          <div>
            <h2 id="methodology-title" className="text-base font-semibold text-[#E9EDF0]">
              Metodologi Fotogrametri UAV &amp; QA/QC Perhitungan Volume
            </h2>
            <p className="text-xs text-[#96A3AE]">
              Simulasi dataset deterministik berbasis algoritma volumetri survei tambang standar industri
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-[#96A3AE] hover:bg-[#242D35] hover:text-[#E9EDF0]"
            aria-label="Tutup modal metodologi"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto px-5 py-4 text-xs leading-relaxed text-[#CBD4DC]">
          {/* Transparency Notice */}
          <div className="flex gap-3 rounded border border-[#D9A036]/40 bg-[#D9A036]/10 p-3">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#D9A036]" />
            <div>
              <p className="font-semibold text-[#F5D384]">Catatan Simulasi Dataset (Portofolio)</p>
              <p className="mt-0.5 text-[#D5DDE3]">
                Model permukaan DSM pada aplikasi ini disintesis secara deterministik (topografi jenjang open-pit, jalan angkut spiral, waste dump multi-lift, dan ROM stockpile di atas pad miring 1,9%) dengan noise fotogrametri RTK (~2–4 cm RMSE). Seluruh perhitungan volume, rekonstruksi bidang dasar, kontur, slope, dan propagasi ketidakpastian dijalankan secara <strong>real-time</strong> menggunakan rumus geospasial asli.
              </p>
            </div>
          </div>

          {/* Acquisition Specs */}
          <section className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDF0]">
              <Compass className="h-4 w-4 text-[#4A8FE7]" />
              1. Spesifikasi Akuisisi Drone &amp; Sistem Koordinat
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[
                ['Sistem Referensi (CRS)', `${crs.code} (${crs.name})`],
                ['Wahana & Sensor', crs.droneModel],
                ['GSD Akuisisi', `${crs.gsdCm.toFixed(1)} cm/px @ ${crs.flightAltitudeAglM} m AGL`],
                ['Overlap Fotogrametri', `Front ${crs.overlapFrontPct}% / Side ${crs.overlapSidePct}%`],
                ['Kontrol Geodetik', `${crs.gcpCount} GCP RTK-PPK Fixed`],
                ['Akurasi Vertikal (RMSEz)', `±${(crs.verticalRmseM * 100).toFixed(1)} cm`],
              ].map(([k, v]) => (
                <div key={k} className="rounded border border-[#263038] bg-[#1C232A] p-2.5">
                  <div className="text-[10px] text-[#8D9BA6]">{k}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-[#E9EDF0]">{v}</div>
                </div>
              ))}
            </div>
          </section>

          {/* Volume Methods */}
          <section className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDF0]">
              <Layers className="h-4 w-4 text-[#2EA89C]" />
              2. Algoritma Integrasi Volume &amp; Bidang Dasar
            </div>
            <div className="space-y-2.5">
              <div className="rounded border border-[#263038] bg-[#1B2228] p-3">
                <div className="font-semibold text-[#E9EDF0]">
                  A. Dual-Triangle TIN Prism Volume (Metode Utama — Standar Civil 3D / Pix4D / Surpac)
                </div>
                <p className="mt-1 text-[#A9B5BF]">
                  Setiap sel grid DSM dipecah menjadi dua prisma segitiga dengan luas proyeksi horizontal{' '}
                  <code className="font-mono text-[#E9EDF0]">A = ½ · Δx · Δy</code>. Bila ketiga titik memiliki tanda beda elevasi sama, volume prisma adalah{' '}
                  <code className="font-mono text-[#E9EDF0]">V = A · (Δz₁ + Δz₂ + Δz₃) / 3</code>. Pada segitiga yang memotong bidang nol (transisi Cut ke Fill), algoritma melakukan{' '}
                  <strong>pemotongan bidang-nol analitis (exact zero-plane clipping)</strong> sehingga tidak terjadi galat pembatalan antara galian dan timbunan.
                </p>
              </div>

              <div className="rounded border border-[#263038] bg-[#1B2228] p-3">
                <div className="font-semibold text-[#E9EDF0]">
                  B. Verifikasi Silang: Grid DoD Cell &amp; Composite Simpson&apos;s 1/3 2D
                </div>
                <p className="mt-1 text-[#A9B5BF]">
                  Untuk menjamin konvergensi numerik (QA/QC), sistem menghitung paralel menggunakan{' '}
                  <strong>DEM of Difference (DoD)</strong> berbasis sel (
                  <code className="font-mono text-[#E9EDF0]">∑ Δzᵢⱼ · Δx · Δy</code>) dan kuadratur{' '}
                  <strong>Simpson 2D</strong>. Discrepancy antar metode ditampilkan langsung (target &lt; 2%).
                </p>
              </div>

              <div className="rounded border border-[#263038] bg-[#1B2228] p-3">
                <div className="font-semibold text-[#E9EDF0]">
                  C. Rekonstruksi Bidang Dasar Stockpile (Toe-Line Base Surface)
                </div>
                <ul className="mt-1 list-disc space-y-1 pl-4 text-[#A9B5BF]">
                  <li>
                    <strong>Triangulated Base (TIN):</strong> Menjaringkan titik elevasi perimeter toe-line menggunakan triangulasi poligon (ear-clipping) lalu menginterpolasi elevasi dasar barycentric — ideal untuk permukaan dasar tidak rata.
                  </li>
                  <li>
                    <strong>Best-Fit Plane (OLS):</strong> Regresi bidang miring{' '}
                    <code className="font-mono text-[#E9EDF0]">z = ax + by + c</code> meminimalkan jumlah kuadrat residual toe-line — ideal untuk ROM pad berdrainase miring.
                  </li>
                  <li>
                    <strong>Average Perimeter / Lowest Point:</strong> Datum horizontal datar; pada lahan miring metode Lowest Point mendemonstrasikan bias overestimasi volume yang umum terjadi saat salah pilih datum.
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* Error Propagation & Conversions */}
          <section className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDF0]">
              <CheckCircle2 className="h-4 w-4 text-[#D9A036]" />
              3. Level of Detection (LoD), Propagasi Galat &amp; Konversi Tambang
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="rounded border border-[#263038] bg-[#1B2228] p-3">
                <div className="font-semibold text-[#E9EDF0]">Ketidakpastian DoD (Wheaton et al., 2010)</div>
                <p className="mt-1 text-[#A9B5BF]">
                  Perubahan elevasi di bawah ambang <code className="font-mono text-[#E9EDF0]">|Δz| &lt; LoD</code> disaring sebagai noise fotogrametri. Galat acak terpropagasi dihitung dengan{' '}
                  <code className="font-mono text-[#E9EDF0]">σ_V = √N · ΔxΔy · √(RMSE₁² + RMSE₂²)</code>, sedangkan batas bias sistematik adalah{' '}
                  <code className="font-mono text-[#E9EDF0]">A_aktif · RMSE_DoD</code>.
                </p>
              </div>
              <div className="rounded border border-[#263038] bg-[#1B2228] p-3">
                <div className="font-semibold text-[#E9EDF0]">Konversi BCM, LCM &amp; Tonase</div>
                <p className="mt-1 text-[#A9B5BF]">
                  Volume galian in-situ dinyatakan dalam <strong>BCM</strong> (Bank Cubic Meter), dikonversi menjadi volume gembur <strong>LCM = BCM × Swell Factor</strong> untuk estimasi ritase dump truck. Pada mode Stockpile, volume terukur adalah LCM dan dikalikan <em>Bulk Loose Density</em> untuk mendapatkan estimasi tonase (metrik ton).
                </p>
              </div>
            </div>
          </section>
        </div>

        <div className="flex items-center justify-between border-t border-[#2E3942] bg-[#13181C] px-5 py-3 text-[11px] text-[#8D9BA6]">
          <span>Verifikasi unit test analitis (cone + zero-plane prism): Lulus &lt; 1,5% error</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-[#25313A] px-3.5 py-1.5 font-medium text-[#E9EDF0] hover:bg-[#31404C]"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}
