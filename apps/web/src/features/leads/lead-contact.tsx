'use client';

import { MessageCircleIcon, PhoneIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { buttonVariants } from '@/components/ui/button';

import { phoneOf } from './lead-phone';

/** Anchor of the contact block, for a link that opens a lead straight at it. */
export const LEAD_CONTACT_ID = 'lead-contact';

/** The phone number the author left in the post, with Zalo and call links; or how to ask for one. */
export function LeadContact({ text }: { text: string }) {
  const t = useTranslations('leads.detail.contact');
  const phone = phoneOf(text);
  return (
    <section id={LEAD_CONTACT_ID} aria-labelledby={`${LEAD_CONTACT_ID}-title`} className="flex scroll-mt-4 flex-col gap-2">
      <h3 id={`${LEAD_CONTACT_ID}-title`} className="text-sm font-semibold">
        {t('title')}
      </h3>
      {phone ? (
        <>
          <p className="text-muted-foreground text-xs">{t('left', { phone: phone.display })}</p>
          <div className="flex flex-wrap gap-2">
            <a
              href={`https://zalo.me/${phone.digits}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('zaloLabel', { phone: phone.display })}
              className={buttonVariants({ size: 'sm' })}
            >
              <MessageCircleIcon data-icon="inline-start" aria-hidden />
              {t('zalo')}
            </a>
            <a href={`tel:${phone.digits}`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              <PhoneIcon data-icon="inline-start" aria-hidden />
              <span className="tabular-nums">{t('call', { phone: phone.display })}</span>
            </a>
          </div>
        </>
      ) : (
        <p className="text-muted-foreground text-xs">{t('none')}</p>
      )}
    </section>
  );
}
