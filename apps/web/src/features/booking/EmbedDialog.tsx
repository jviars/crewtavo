/** Online booking → Embed: the code that puts a form on the business's own website, and where it goes on the usual site builders. */
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Section } from "@/components/ui/Section";
import { copyText } from "@/lib/clipboard";
import { msg, T, t } from "@/lib/i18n";
import { embedCode, nextEmbedCode } from "./embed";
import styles from "./EmbedDialog.module.css";
import { Select } from "@/components/ui/Select";

/**
 * A site builder and where the code goes in it. A site built by a developer gets DeveloperSteps
 * instead. `framed`: the builder puts the code in a frame of its own, so the page's ?promo= never
 * reaches the script (embed.ts).
 */
interface Builder { id: string; label: string; steps?: string[]; note?: string; framed?: boolean }

const strong = (inner: ReactNode) => <strong>{inner}</strong>;
const code = (inner: ReactNode) => <code className={styles.inline}>{inner}</code>;
const codeNowrap = (inner: ReactNode) => <code className={`${styles.inline} nowrap`}>{inner}</code>;
/** One step or note of a builder's instructions: a whole sentence with its emphasis and code inside. */
const Step = ({ text }: { text: string }) => <T text={text} strong={strong} code={code} codeNowrap={codeNowrap} />;

/** What a link with ?promo= does, where the script runs on the page itself. The code is pasted inline, so a form put on a site before the script handed codes on needs it again. */
const PAGE_PROMO = msg("A link to your page like <code>yoursite.com/quote?promo=SPRING15</code> fills in the code on the form. Already have the form on your site? Copy the code again and paste it over the old one, so these links work.");
/** Where the builder frames the code: the form's own link (below) takes the code instead. */
const FRAMED_PROMO = msg("Codes in your page's link don't reach the form on this site builder. To share a promo code, use this form's own link below with <codeNowrap>?promo=</codeNowrap> and the code on the end.");

// From each builder's help pages (October 2026). Keep in step with the embedding page in the website docs.
const BUILDERS: Builder[] = [
  {
    id: "squarespace",
    label: msg("Squarespace", "site"),
    steps: [
      msg("Edit the page. Where the form should go, click <strong>Add block</strong> (or <strong>+</strong>), then <strong>Code</strong>."),
      msg("Click the pencil on the new block and paste the code over what's in it. Leave <strong>Display Source</strong> off."),
      msg("Save and publish. While you're signed in, Squarespace may not show the form; open the page in a private window to see it."),
    ],
    note: msg("Needs the Core, Plus or Advanced plan (or Business or Commerce on older plans). On other plans, link a button to the form instead."),
  },
  {
    id: "wix",
    label: msg("Wix", "site"),
    steps: [
      msg("In the Wix Editor, click <strong>Add Elements</strong>, then <strong>Embed Code</strong>, then <strong>Embed HTML</strong>."),
      msg("Click the new box, then <strong>Enter Code</strong>. Paste the code and click <strong>Apply</strong>."),
      msg("Drag the box's bottom edge down until the whole form shows. Wix keeps the box at the size you give it."),
      msg("Publish."),
    ],
    framed: true,
  },
  {
    id: "wordpress",
    label: msg("WordPress", "site"),
    steps: [
      msg("Edit the page. Click <strong>+</strong>, search for <strong>Custom HTML</strong>, and add that block where the form should go."),
      msg("Paste the code into the block."),
      msg("Click <strong>Update</strong> (or <strong>Publish</strong>)."),
    ],
    note: msg("On WordPress.com, this needs a paid plan with hosting features turned on; the free plan removes the code. WordPress sites hosted anywhere else work as they are."),
  },
  {
    id: "godaddy",
    label: msg("GoDaddy", "site"),
    steps: [
      msg("In the website editor, hover between two sections and click <strong>+</strong> to add a section. Search for <strong>HTML</strong> and add it."),
      msg("Paste the code into <strong>Custom Code</strong> and click <strong>Done</strong>."),
      msg("Publish."),
    ],
    framed: true,
  },
  {
    id: "google-sites",
    label: msg("Google Sites", "site"),
    steps: [
      msg("Click <strong>Insert</strong>, then <strong>Embed</strong>, then the <strong>Embed code</strong> tab."),
      msg("Paste the code, click <strong>Next</strong>, then <strong>Insert</strong>."),
      msg("Drag the box's bottom edge down until the whole form shows, then <strong>Publish</strong>."),
    ],
    framed: true,
  },
  { id: "developer", label: msg("Built by a developer", "site") },
  {
    id: "other",
    label: msg("Something else", "site"),
    steps: [
      msg("Find the block for adding your own code. It's usually called <strong>Embed</strong>, <strong>HTML</strong>, <strong>Custom code</strong> or <strong>Code</strong>."),
      msg("Paste the code into it where the form should go, and publish."),
      msg("If the form shows in a box with its own scroll bar, the site builder left out the part that fits it to the form. It still works; make the box taller if you can. Codes in your page's link won't reach it then either, so share the form's own link below with the code."),
    ],
  },
];
export function EmbedDialog({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const embed = embedCode(url, name);
  const [builderId, setBuilderId] = useState(BUILDERS[0]!.id);
  const builder = BUILDERS.find((b) => b.id === builderId) ?? BUILDERS[0]!;

  return (
    <Dialog open onClose={onClose} title={t("Put this form on your website")} description={name} size="lg">
      <div className="dialog-body">
        <div className={styles.codeBlock}>
          <pre className={styles.code}>{embed}</pre>
          <div className={styles.copyRow}>
            <Button variant="primary" icon="copy" onClick={() => copyText(embed, t("Embed code copied"))}>{t("Copy code")}</Button>
            <span className={styles.quiet}>{t("Paste it where the form should go. The form grows and shrinks to fit, and what people send comes in under Requests, the same as from the link.")}</span>
          </div>
        </div>
        <Section level={3} title={t("Where to paste it")}>
          <div className={styles.part}>
            <Field label={t("Your website is on")}>
              <Select className="select" value={builder.id} onChange={(e) => setBuilderId(e.target.value)}>
                {BUILDERS.map((b) => <option key={b.id} value={b.id}>{t(b.label)}</option>)}
              </Select>
            </Field>
            {builder.steps ? (
              <ol className={styles.steps} role="list" aria-label={t("Steps for {builder}", { builder: t(builder.label) })}>
                {builder.steps.map((step, i) => <li key={`${builder.id}-${i}`}><Step text={step} /></li>)}
              </ol>
            ) : (
              <DeveloperSteps name={name} url={url} />
            )}
            {builder.note && <p className={styles.quiet}><Step text={builder.note} /></p>}
            <p className={styles.quiet}><Step text={builder.framed ? FRAMED_PROMO : PAGE_PROMO} /></p>
          </div>
        </Section>
        <Section level={3} title={t("Can't add code? Link to the form instead")}>
          <div className={styles.part}>
            <p className={styles.quiet}>{t("Any website can have a button, like “Get a quote”, that opens the form's link. It works on every plan.")}</p>
            <span className={styles.copy}>
              <code className="code-pill grow">{url}</code>
              <Button size="sm" icon="copy" aria-label={t("Copy link")} onClick={() => copyText(url, t("Link copied"))}>{t("Copy")}</Button>
              {/* To see the form as clients do: on a phone this dialog is the only way to its link. */}
              <a className="btn btn-sm" href={url} target="_blank" rel="noreferrer" aria-label={t("Open the form")}><Icon name="external" size={14} />{t("Open")}</a>
            </span>
            <p className={styles.quiet}>{t("With a promo code, add it on the end:")} <code className={styles.inline}>{`${url}?promo=SPRING15` /* i18n-ignore: a web address, not words */}</code></p>
          </div>
        </Section>
      </div>
    </Dialog>
  );
}

type Framework = "astro" | "next" | "other";

/** For a site in code: Astro takes the code as it is, Next.js gets it as a component (embed.ts). */
function DeveloperSteps({ name, url }: { name: string; url: string }) {
  const [framework, setFramework] = useState<Framework>("astro");
  const component = nextEmbedCode(url, name);
  const pick = (value: Framework, label: string) => <button type="button" aria-pressed={framework === value} onClick={() => setFramework(value)}>{label}</button>;
  return (
    <div className={styles.part}>
      <div className="segmented" role="group" aria-label={t("Built with")} style={{ justifySelf: "start" }}>
        {pick("astro", "Astro")}
        {pick("next", "Next.js")}
        {pick("other", t("Other"))}
      </div>
      {framework === "astro" ? (
        <ol className={styles.steps} role="list" aria-label={t("Steps for Astro")}>
          <li><T text="Paste the code above into a <code>.astro</code> page or component, where the form should go. Astro bundles the script, which is fine. With two forms on a page, the script only needs to be there once." code={code} /></li>
          <li><T text="Not straight into an <code>.mdx</code> page: MDX reads the script's braces as code. Put the form in a <code>.astro</code> component and use that there." code={code} /></li>
        </ol>
      ) : framework === "next" ? (
        <ol className={styles.steps} role="list" aria-label={t("Steps for Next.js")}>
          <li>
            <div className={styles.part}>
              <span><T text="Use this instead of the code above. JSX can't take that as it is, and React won't reliably run a script written into a page. Save it as a component, like <code>components/BookingForm.tsx</code> (or <code>.jsx</code>):" code={code} /></span>
              <pre className={styles.code}>{component}</pre>
              <Button size="sm" icon="copy" style={{ justifySelf: "start" }} onClick={() => copyText(component, t("Component copied"))}>{t("Copy component")}</Button>
            </div>
          </li>
          <li><T text="Render {formComponent} where the form should go. It works in the App Router (as a server component) and the Pages Router." formComponent={<code className={styles.inline}>{"<BookingForm />" /* i18n-ignore: a tag name */}</code>} /></li>
        </ol>
      ) : (
        <ol className={styles.steps} role="list" aria-label={t("Steps for other sites")}>
          <li>{t("Plain HTML pages, or the templates of a site generator like Hugo, Eleventy or Jekyll: paste the code above as it is. Markdown files may strip it out.")}</li>
          <li><T text="In an app framework (React, Vue, Svelte), render the frame like the Next.js version does and load the script once, from the page's {headTag}. A script inside a component's markup usually doesn't run." headTag={<code className={styles.inline}>{"<head>" /* i18n-ignore: a tag name */}</code>} /></li>
        </ol>
      )}
    </div>
  );
}
