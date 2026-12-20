/**
 * A fake media element for jsdom, which has no decoder: each `<video>` gets a
 * small playback model (`fake(el)`) the test drives by hand. `next` sets what
 * the following elements are born with.
 */

/** What the fake element is doing; one per `<video>`. */
export interface Fake {
  time: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
  width: number;
  plays: number;
}
/** What the next fake element is born with / does. */
export const next = { width: 640, refuseSound: false };
export const fakes = new WeakMap<HTMLMediaElement, Fake>();
export const fake = (el: Element | null): Fake => {
  const f = fakes.get(el as HTMLMediaElement);
  if (!f) throw new Error("no fake");
  return f;
};

export function install() {
  const proto = HTMLMediaElement.prototype;
  const state = (el: HTMLMediaElement): Fake => {
    let f = fakes.get(el);
    if (!f) {
      f = { time: 0, duration: 10, paused: true, ended: false, muted: true, width: next.width, plays: 0 };
      fakes.set(el, f);
    }
    return f;
  };
  const def = (name: string, desc: PropertyDescriptor) => Object.defineProperty(proto, name, { configurable: true, ...desc });
  def("currentTime", {
    get(this: HTMLMediaElement) {
      return state(this).time;
    },
    set(this: HTMLMediaElement, v: number) {
      const f = state(this);
      f.time = v;
      f.ended = v >= f.duration;
    },
  });
  def("duration", { get: function (this: HTMLMediaElement) { return state(this).duration; } });
  def("paused", { get: function (this: HTMLMediaElement) { return state(this).paused; } });
  def("ended", { get: function (this: HTMLMediaElement) { return state(this).ended; } });
  // `videoWidth` lives on the video element's own prototype in jsdom.
  Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return state(this).width;
    },
  });
  def("readyState", { get: function (this: HTMLMediaElement) { return 4; } });
  def("muted", {
    get(this: HTMLMediaElement) {
      return state(this).muted;
    },
    set(this: HTMLMediaElement, v: boolean) {
      state(this).muted = v;
    },
  });
  proto.play = function (this: HTMLMediaElement) {
    const f = state(this);
    f.plays += 1;
    if (!f.muted && next.refuseSound) {
      return Promise.reject(Object.assign(new Error("no gesture"), { name: "NotAllowedError" }));
    }
    f.paused = false;
    return Promise.resolve();
  };
  proto.pause = function (this: HTMLMediaElement) {
    state(this).paused = true;
  };
}
