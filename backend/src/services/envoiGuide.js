/**
 * Envoi du lien d'acces a l'acheteur, par email.
 *
 * Passe par Resend, qui ne demande qu'une cle API et un domaine d'expedition
 * verifie. Aucune dependance ajoutee : leur API est un simple POST JSON.
 *
 * Variables attendues :
 *   RESEND_API_KEY        cle d'envoi
 *   EBOOK_EMAIL_EXPEDITEUR  ex. "NET ZONE <guide@fozone.org>" ; le domaine
 *                           doit etre verifie chez Resend, sinon l'envoi est
 *                           refuse ou finit en indesirables
 *
 * Sans cle configuree, l'envoi est ignore sans faire echouer la vente : la
 * licence existe, le dashboard la montre comme non envoyee, et le lien part
 * a la main. Un acheteur qui a paye ne doit jamais rester sans rien parce
 * qu'un service tiers est mal configure.
 */

const logger = require('../config/logger');
const { supabaseAdmin } = require('../config/database');

const RESEND_URL = 'https://api.resend.com/emails';

function echapper(valeur) {
  return String(valeur == null ? '' : valeur)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function lienWhatsapp() {
  const chiffres = String(process.env.EBOOK_SUPPORT_WHATSAPP || '').replace(/\D/g, '');
  return chiffres ? 'https://wa.me/' + chiffres : null;
}

function corpsHtml(licence) {
  const prenom = echapper(licence.prenom || licence.nom || '');
  const lien = echapper(licence.lien);
  const editeur = echapper(process.env.EBOOK_EDITEUR_NOM || process.env.EBOOK_SUPPORT_NOM || 'NET ZONE');
  const appareils = licence.max_appareils || 2;
  const whatsapp = lienWhatsapp();

  const reference = echapper(licence.reference || '');

  // Volontairement nu. Un message transactionnel qui ressemble a une
  // publicite - carte, fond colore, gros bouton d'appel a l'action - part
  // dans l'onglet Promotions de Gmail. Ici : pas de cadre, pas de couleur de
  // fond, pas de bouton, un lien ordinaire. Cela ne garantit rien, le
  // classement reste a Gmail, mais cela retire les signaux les plus voyants.
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"></head>
<body style="margin:0;padding:16px;font-family:-apple-system,'Segoe UI',system-ui,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a">
  <p>Bonjour ${prenom},</p>

  <p>Voici ton acc&egrave;s personnel au guide &laquo;&nbsp;Lancer sa Wi-Fi Zone&nbsp;&raquo;&nbsp;:</p>

  <p><a href="${lien}">${lien}</a></p>

  <p>&Agrave; ta premi&egrave;re ouverture, tu choisiras un mot de passe. Note-le&nbsp;: il te servira
     &agrave; ouvrir le guide sur tes autres appareils. Ton acc&egrave;s fonctionne sur
     ${appareils} appareils au maximum, ton t&eacute;l&eacute;phone et ton ordinateur par exemple.</p>

  <p>Cet exemplaire porte ton nom sur chacune de ses pages. Il t'est personnel&nbsp;:
     merci de ne pas le partager.</p>

  ${whatsapp
    ? `<p>Une question&nbsp;? R&eacute;ponds &agrave; ce message, ou &eacute;cris-moi sur WhatsApp&nbsp;:
       <a href="${echapper(whatsapp)}">${echapper(process.env.EBOOK_SUPPORT_WHATSAPP || '')}</a></p>`
    : '<p>Une question&nbsp;? R&eacute;ponds simplement &agrave; ce message.</p>'}

  <p>${editeur}${reference ? `<br><span style="color:#888;font-size:13px">R&eacute;f&eacute;rence ${reference}</span>` : ''}</p>
</body></html>`;
}

function corpsTexte(licence) {
  const prenom = licence.prenom || licence.nom || '';
  const appareils = licence.max_appareils || 2;

  const editeur = process.env.EBOOK_EDITEUR_NOM || process.env.EBOOK_SUPPORT_NOM || 'NET ZONE';
  const whatsapp = process.env.EBOOK_SUPPORT_WHATSAPP || '';

  return `Bonjour ${prenom},

Voici ton accès personnel au guide « Lancer sa Wi-Fi Zone » :

${licence.lien}

À ta première ouverture, tu choisiras un mot de passe. Note-le : il te servira
à ouvrir le guide sur tes autres appareils. Ton accès fonctionne sur
${appareils} appareils au maximum, ton téléphone et ton ordinateur par exemple.

Cet exemplaire porte ton nom sur chacune de ses pages. Il t'est personnel :
merci de ne pas le partager.

Une question ? Réponds à ce message${whatsapp ? ', ou écris-moi sur WhatsApp au ' + whatsapp : ''}.

${editeur}${licence.reference ? '\nRéférence ' + licence.reference : ''}`;
}

/** Note dans la licence ce qui est parti, ou pourquoi rien n'est parti. */
async function noterEnvoi(licenceId, canal, erreur) {
  if (!licenceId) return;

  const { error } = await supabaseAdmin
    .from('ebook_licences')
    .update({
      lien_envoye_le: erreur ? null : new Date().toISOString(),
      lien_envoye_par: erreur ? null : canal,
      erreur_envoi: erreur ? String(erreur).slice(0, 500) : null
    })
    .eq('id', licenceId);

  if (error) logger.warn('guide: suivi d\'envoi non enregistre', { licence: licenceId, error: error.message });
}

/**
 * Envoie le lien par email.
 *
 * Ne leve jamais : une vente encaissee ne doit pas echouer parce qu'un email
 * n'est pas parti. Le resultat dit ce qui s'est passe, et la licence le garde.
 *
 * @returns {Promise<{envoye: boolean, raison?: string}>}
 */
/**
 * Remet l'expediteur dans la forme attendue par Resend.
 *
 * Une variable d'environnement se colle souvent avec les guillemets qui
 * l'entouraient dans la documentation, ou sans les chevrons. Resend refuse
 * alors tout l'envoi avec une 422, pour une faute de frappe invisible dans
 * le tableau de bord.
 */
function normaliserExpediteur(valeur) {
  let v = String(valeur || '').trim();
  if (!v) return '';

  // Guillemets englobants colles par erreur.
  if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1).trim();

  // Deja au bon format, ou simple adresse : on n'y touche pas.
  if (/^[^<>]*<[^<>@\s]+@[^<>@\s]+>$/.test(v)) return v;
  if (/^[^<>@\s]+@[^<>@\s]+$/.test(v)) return v;

  // « NET ZONE guide@fozone.org » : on remet les chevrons autour de l'adresse.
  const adresse = v.match(/[^<>@\s]+@[^<>@\s]+/);
  if (!adresse) return v;

  const nom = v.replace(adresse[0], '').replace(/[<>]/g, '').trim();
  return nom ? nom + ' <' + adresse[0] + '>' : adresse[0];
}

async function envoyerLien(licence) {
  const cle = process.env.RESEND_API_KEY;
  const expediteur = normaliserExpediteur(process.env.EBOOK_EMAIL_EXPEDITEUR);

  if (!licence.email) {
    await noterEnvoi(licence.id, null, 'aucune adresse email');
    return { envoye: false, raison: 'aucune adresse email' };
  }

  if (!cle || !expediteur) {
    const raison = 'envoi non configure (RESEND_API_KEY ou EBOOK_EMAIL_EXPEDITEUR manquant)';
    logger.warn('guide: ' + raison, { reference: licence.reference });
    await noterEnvoi(licence.id, null, raison);
    return { envoye: false, raison };
  }

  try {
    const reponse = await fetch(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + cle,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: expediteur,
        to: [licence.email],
        subject: 'Ton accès au guide' + (licence.reference ? ' (' + licence.reference + ')' : ''),
        html: corpsHtml(licence),
        text: corpsTexte(licence),
        // Une reponse de l'acheteur atterrit chez l'editeur, et non dans le
        // vide. Gmail tient compte des echanges reels entre deux adresses.
        ...(process.env.EBOOK_EMAIL_REPONSE ? { reply_to: process.env.EBOOK_EMAIL_REPONSE } : {})
      })
    });

    if (!reponse.ok) {
      const detail = await reponse.text();
      const raison = 'Resend a refusé (' + reponse.status + ') : ' + detail.slice(0, 200);
      logger.error('guide: email refuse', { reference: licence.reference, statut: reponse.status, detail: detail.slice(0, 300) });
      await noterEnvoi(licence.id, null, raison);
      return { envoye: false, raison };
    }

    logger.info('guide: lien envoye par email', { reference: licence.reference });
    await noterEnvoi(licence.id, 'email', null);
    return { envoye: true };
  } catch (erreur) {
    logger.error('guide: envoi impossible', { reference: licence.reference, error: erreur.message });
    await noterEnvoi(licence.id, null, erreur.message);
    return { envoye: false, raison: erreur.message };
  }
}

module.exports = { envoyerLien };
