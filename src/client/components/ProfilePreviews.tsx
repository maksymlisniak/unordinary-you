export function ProfilePreviews({ image }: { image: string }) {
  return <section aria-labelledby="profile-preview-title" className="mx-auto mt-5 w-full max-w-[360px]">
    <div className="flex items-baseline justify-between gap-2"><h4 id="profile-preview-title" className="font-display-zine text-lg font-bold">Your picture in a profile</h4><span className="font-mono-label text-[10px] uppercase tracking-wider text-[#8d7a6a]">Preview</span></div>
    <div className="mt-3 border border-[#181513]/15 bg-white p-4 text-[#181513]">
      <div className="flex items-center justify-between border-b border-[#181513]/10 pb-3"><span className="text-sm font-bold">your.profile</span><span className="text-lg leading-none text-[#62564d]" aria-hidden="true">⋯</span></div>
      <div className="flex items-center gap-5 pt-4"><div className="rounded-full bg-gradient-to-tr from-[#e8ae63] via-[#bd405f] to-[#764b91] p-[2px]"><img src={image} alt="" className="h-16 w-16 rounded-full border-2 border-white object-cover" /></div><div><p className="text-sm font-semibold">Your name</p><p className="mt-1 text-xs text-[#62564d]">A little more you.</p></div></div>
    </div>
    <p className="mt-2 text-xs text-[#62564d]">A sample social profile, just to see how it looks.</p>
  </section>;
}
