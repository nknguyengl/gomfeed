import { useTranslations } from 'next-intl';

import { PromiseTitle } from './promise-title';

export function PromiseSection() {
  const t = useTranslations('landing');
  const drafts = (['ha', 'quan'] as const).map((k) => ({
    key: k,
    meta: t(`promise.${k}Meta`),
    post: t(`promise.${k}Post`),
    draft: t(`promise.${k}Draft`),
  }));
  return (
    <section className="lp-section lp-ground-inverse lp-promise" id="loi-hua" aria-labelledby="loi-hua-h">
      <div className="lp-wrap">
        <PromiseTitle id="loi-hua-h" text={t('promise.title')} />
        <p className="lp-promise__sub">{t('promise.text')}</p>
        <div className="lp-queue" aria-hidden="true">
          {drafts.map((d) => (
            <div key={d.key} className="lp-approve">
              <div className="lp-approve__post">
                <small>{d.meta}</small>
                {d.post}
              </div>
              <div className="lp-approve__draft">
                <small>{t('promise.draftLabel')}</small>
                {d.draft}
              </div>
              <div className="lp-approve__acts">
                <span>{t('approve')}</span>
                <span>{t('edit')}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
