from common import FONT, run

# Films by number of shots, at 30 fps: frames from one shot's start to the next, frames of cross-fade, zoom, and audio fades in seconds.
FILMS = {
    4: {"shot": 120, "fade": 27, "zoom": 0.055, "fade_in": 0.75, "fade_out": 2},
    6: {"shot": 60, "fade": 9, "zoom": 0.03, "fade_in": 0.5, "fade_out": 1.5},
}


def render_video(folder, count=4):
    film = FILMS[count]
    shot, fade, zoom = film["shot"], film["fade"], film["zoom"]
    seconds = shot * count // 30
    inputs = []
    filters = []
    for i in range(count):
        inputs += ["-i", str(folder / f"frame-{i}.png")]
        frames = shot if i == count - 1 else shot + fade
        t = f"(on/{frames - 1})"
        ease = f"{t}*{t}*(3-2*{t})"
        scale = f"1.015+{zoom}*({ease})" if i % 2 == 0 else f"{1.015 + zoom:.3f}-{zoom}*({ease})"
        filters.append(
            f"[{i}:v]scale=2560:1440,zoompan=z='{scale}':"
            f"x='(iw-iw/zoom)*{0.46 if i % 2 == 0 else 0.54}':y='(ih-ih/zoom)/2':"
            f"d={frames}:s=2560x1440:fps=30,scale=1280:720:flags=lanczos,setsar=1[v{i}]")
    previous = "v0"
    for i in range(1, count):
        mix = "P*P*(3-2*P)"
        filters.append(f"[{previous}][v{i}]xfade=transition=custom:duration={fade / 30}:offset={shot * i // 30}:"
                       f"expr='A*({mix})+B*(1-({mix}))'[x{i}]")
        previous = f"x{i}"
    filters.append(f"[{previous}]drawtext=fontfile='{FONT}':text='Unordinary You':fontcolor=0xfff3e0:"
                   "fontsize=24:borderw=1:bordercolor=0x251d1a@0.7:x=w-tw-36:y=h-th-30,format=yuv420p[out]")
    result = folder / "story.mp4"
    run("ffmpeg", "-v", "error", "-filter_complex_threads", "1", *inputs,
        "-i", str(folder / "music.wav"), "-filter_complex", ";".join(filters),
        "-map", "[out]", "-map", f"{count}:a", "-af",
        f"highpass=f=40,lowpass=f=12500,apad,afade=t=in:st=0:d={film['fade_in']},afade=t=out:st={seconds - film['fade_out']}:d={film['fade_out']}",
        "-t", str(seconds), "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
        "-c:a", "aac", "-movflags", "+faststart", str(result))
    return result
