/**
 * Code that downloads when it's first wanted rather than with every page, for what has to show at
 * once: the app's frame, Home, and the screens before the app (signing in, setup). React Router's
 * `lazy` shows nothing at all until a screen opened first is in; React's own lazy waits a moment
 * even for code already in, so its fallback shows in between and a skeleton that was up starts over
 * (fading in from nothing). A component here shows straight away once its module is in, so fetching
 * the module ahead (calling it) means nothing waits at all.
 */
import type { ComponentType } from "react";

/** A module downloaded once, when first called, and kept in `loaded`. A download that failed is tried again on the next call. */
export interface Module<M> {
  (): Promise<M>;
  loaded?: M;
}

export function loadable<M>(load: () => Promise<M>): Module<M> {
  let loading: Promise<M> | undefined;
  const module: Module<M> = () =>
    (loading ??= load().then(
      (loaded) => (module.loaded = loaded),
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    ));
  return module;
}

/** The names of a module's exports that are components, so one named wrong fails the type check. */
export type ComponentName<M> = { [K in keyof M]: K extends string ? (M[K] extends ComponentType<never> ? K : never) : never }[keyof M];

/**
 * One of a module's components, shown as soon as the module is in. Until then it suspends (the
 * nearest Suspense shows its fallback); a download that fails goes to the nearest error screen
 * (RouteError, which reloads once for a newer build), and shown again, it downloads again.
 */
export function deferred<M, K extends ComponentName<M>>(module: Module<M>, name: K): M[K] {
  let failed: { error: unknown } | undefined;
  function Deferred(props: object) {
    const Loaded = module.loaded?.[name] as ComponentType<object> | undefined;
    if (Loaded) return <Loaded {...props} />;
    if (failed) {
      const { error } = failed;
      failed = undefined;
      throw error;
    }
    // Suspense waits on what's thrown, as with React's lazy: here a promise that settles once the
    // module is in or has failed, so the next try shows it or throws the failure.
    throw module().then(
      () => undefined,
      (error: unknown) => {
        failed = { error };
      },
    );
  }
  return Deferred as M[K];
}
