import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, input } from '@angular/core';
import type { ConsentContent } from '../../core/api-product';
import { isColor, onPrimary, servedText } from './consent.model';

/**
 * Faithful live render of packages/sdk-web/src/consent.ts: the SDK module mounts itself on document.body with a fixed overlay,
 * so it cannot be hosted in a card; this copies its markup and CSS (same class names and variables) inside a Shadow DOM,
 * with the overlay positioned against the stage instead of the viewport. Keep in sync with the SDK file.
 * The default colours (.w and .w.d) are the SDK's --abg / --afg / --ap / --apf defaults (teal #007C80 / #3ED6D0, white / #1C1C1E).
 */
@Component({
  selector: 'st-consent-preview',
  encapsulation: ViewEncapsulation.ShadowDom,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="w" [class.d]="dark()" [class.bl]="pos() === 'bottom-left'" [class.c]="pos() === 'center'"
      [style.--p]="style().primary || null" [style.--pf]="style().primary ? pf() : null" [style.--bg]="style().background || null" [style.--fg]="style().text || null" [style.--f]="style().font || null">
      <div class="b" role="group" [attr.aria-label]="t().title">
        @if (logo()) { <img [src]="logo()" alt="" /> }
        <h2>{{ t().title }}</h2>
        <p>{{ t().body }}</p>
        <ul class="l" [hidden]="!expanded()">
          @for (c of content().categories; track c.key) {
            <li><input type="checkbox" [id]="'pt-' + c.key" [checked]="c.required || c.key === 'necessary'" [disabled]="c.required || c.key === 'necessary'" />
              <label [for]="'pt-' + c.key"><strong>{{ t().categories[c.key]?.label || c.key }}</strong><small>{{ t().categories[c.key]?.description }}</small></label></li>
          }
        </ul>
        <div class="r">
          <button type="button">{{ t().reject_all }}</button>
          <button type="button" [attr.aria-expanded]="expanded()">{{ expanded() ? t().save : t().customize }}</button>
          <button type="button">{{ t().accept_all }}</button>
        </div>
        @if (t().refuse_measurement) { <button type="button" class="x">{{ t().refuse_measurement }}</button> }
      </div>
    </div>
  `,
  styles: `
    :host{display:block;position:relative;height:440px;overflow:hidden;border:1px solid var(--border);border-radius:12px;background:var(--surface-2)}
    .page{padding:20px;display:grid;gap:12px;opacity:.5} .page i{display:block;height:14px;border-radius:6px;background:var(--border-strong)} .page i:nth-child(2){width:70%} .page i:nth-child(3){width:45%}
    *{box-sizing:border-box}
    .w{position:absolute;z-index:1;inset:0;display:flex;align-items:flex-end;justify-content:center;padding:12px;pointer-events:none;
     --bg:#FFFFFF;--fg:#000000;--p:#007C80;--pf:#FFFFFF;--bd:#D2D2D7;font-family:var(--f,system-ui,-apple-system,"Segoe UI",sans-serif)}
    .w.d{--bg:#1C1C1E;--fg:#FFFFFF;--p:#3ED6D0;--pf:#000000;--bd:#38383A}
    .w.bl{justify-content:flex-start}
    .w.c{align-items:center;background:rgb(0 0 0/.45)}
    .b{pointer-events:auto;width:100%;max-width:720px;max-height:100%;overflow:auto;background:var(--bg);color:var(--fg);border:1px solid var(--bd);border-radius:12px;padding:20px;box-shadow:0 8px 32px rgb(0 0 0/.2);font-size:15px;line-height:1.5}
    .bl .b{max-width:380px}
    h2{margin:0 0 8px;font-size:17px;font-weight:600}
    p{margin:0 0 16px}
    img{height:28px;margin-bottom:8px;display:block}
    .r{display:flex;gap:8px;flex-wrap:wrap}
    button{flex:1 1 140px;min-height:44px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;color:var(--pf);background:var(--p);border:2px solid var(--p);border-radius:8px}
    button:hover{filter:brightness(1.1)}
    .x{display:block;flex:none;min-height:24px;margin:12px 0 0;padding:0;font-size:13px;font-weight:400;background:none;border:0;color:inherit;text-decoration:underline;opacity:.85}
    button:focus-visible,input:focus-visible{outline:3px solid var(--fg);outline-offset:2px}
    .l{margin:0 0 16px;padding:0;list-style:none;border-top:1px solid var(--bd)}
    .l li{display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--bd)}
    .l input{width:22px;height:22px;margin:2px 0 0;accent-color:var(--p);flex:none}
    .l label{display:block;cursor:pointer}.l small{display:block;opacity:.85}
    .l[hidden]{display:none}
  `,
})
export class ConsentPreview {
  readonly content = input.required<ConsentContent>();
  readonly lang = input('en');
  readonly dark = input(false);
  readonly expanded = input(false);
  /** The project's setting: the replay text only says fields are masked when they are. */
  readonly maskInputs = input(true);
  /** As the SDK: a colour the browser does not know counts as not set. */
  protected readonly style = computed(() => { const s = this.content().settings.style, ok = (c?: string) => (c && isColor(c) ? c : undefined); return { ...s, primary: ok(s.primary), background: ok(s.background), text: ok(s.text) }; });
  protected readonly pos = computed(() => this.style().position ?? 'bottom');
  /** The texts as the SDK gets them from the server: {days}, and with exempt measurement on, the note and the refusal control. */
  protected readonly t = computed(() => {
    const c = this.content(), lang = c.texts[this.lang()] ? this.lang() : 'en';
    return servedText(c.texts[lang], lang, c.settings, this.maskInputs());
  });
  protected readonly pf = computed(() => onPrimary(this.style().primary ?? ''));
  // Same guard as the SDK: https URLs or absolute paths only.
  protected readonly logo = computed(() => { const u = this.style().logo_url; return u && /^(https:|\/)/.test(u) ? u : ''; });
}
