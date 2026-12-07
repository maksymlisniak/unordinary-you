type VariantKey = "darkroom" | "zine" | "gallery";

const VARIANTS: ReadonlyArray<{
  key: VariantKey;
  label: string;
  href: string;
}> = [
  { key: "darkroom", label: "Darkroom", href: "/" },
  { key: "zine", label: "Zine", href: "/zine" },
  { key: "gallery", label: "Gallery", href: "/gallery" },
];

export function VariantSwitcher({
  active,
  tone = "dark",
}: {
  active: VariantKey;
  tone?: "dark" | "light";
}) {
  const containerClass =
    tone === "dark"
      ? "border-[#322c25] bg-[#1a1714] text-[#b5ab9c]"
      : "border-[#181513]/15 bg-black/[0.04] text-[#524a42]";

  const activeClass =
    tone === "dark"
      ? "bg-[#f3ede2] text-[#11100f]"
      : "bg-[#181513] text-[#fcf8f0]";

  const inactiveClass =
    tone === "dark"
      ? "text-[#b5ab9c] hover:text-[#f3ede2]"
      : "text-[#524a42] hover:text-[#181513]";

  return (
    <nav
      aria-label="Landing design variants"
      className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 text-xs font-medium ${containerClass}`}
    >
      {VARIANTS.map((variant) => {
        const isCurrent = variant.key === active;
        return (
          <a
            key={variant.key}
            href={variant.href}
            aria-current={isCurrent ? "page" : undefined}
            className={`rounded-full px-2.5 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243] ${
              isCurrent ? activeClass : inactiveClass
            }`}
          >
            {variant.label}
          </a>
        );
      })}
    </nav>
  );
}
