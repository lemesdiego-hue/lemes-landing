#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { marked } from 'marked';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carregar constantes estruturais do build.py via Python para garantir sincronia absoluta
function getSiteConstants() {
  const pythonCmd = `import sys; sys.path.append('${__dirname}'); import build, json; print(json.dumps({'NAP': build.NAP, 'WHATS': build.WHATS, 'LANDING': build.LANDING, 'PRACTICES': build.PRACTICES, 'CSS': build.CSS, 'JS': build.JS, 'ZAP_SVG': build.ZAP_SVG, 'FONTS': build.FONTS, 'BIO': build.BIO, 'PERFIL': build.PERFIL, 'PERFIL_SLUG': build.PERFIL_SLUG, 'PERSON': build._person()}))`;
  try {
    const stdout = execSync(`python3 -c "${pythonCmd}"`, { encoding: 'utf8' });
    return JSON.parse(stdout);
  } catch (err) {
    console.error("❌ Erro ao ler constantes do build.py via Python:", err.message);
    process.exit(1);
  }
}

// Meta description com no máximo ~155 caracteres, cortando numa palavra inteira
function cortarMeta(t) {
  if (!t || t.length <= 155) return t;
  return t.slice(0, 152).replace(/\s+\S*$/, '') + '…';
}

// Parsear Frontmatter manualmente
function parseMarkdownWithFrontmatter(content) {
  const frontmatterRegex = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;
  const match = content.match(frontmatterRegex);
  
  if (!match) {
    return {
      metadata: {},
      body: content
    };
  }

  const yamlBlock = match[1];
  const body = match[2];
  const metadata = {};

  yamlBlock.split('\n').forEach(line => {
    const colonIndex = line.indexOf(':');
    if (colonIndex > -1) {
      const key = line.slice(0, colonIndex).trim();
      let value = line.slice(colonIndex + 1).trim();
      // Remover aspas em volta do valor se houver
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      } else if (value.startsWith('[') && value.endsWith(']')) {
        try {
          value = JSON.parse(value);
        } catch {
          // Mantém string original se não for JSON válido
        }
      }
      metadata[key] = value;
    }
  });

  return { metadata, body };
}

// Formatação amigável de data brasileira (Ex: 09 de agosto de 2026)
function formatBrazilianDate(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  
  const months = [
    'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
  ];
  
  const day = parseInt(parts[2], 10);
  const month = months[parseInt(parts[1], 10) - 1];
  const year = parts[0];
  
  return `${day} de ${month} de ${year}`;
}

// Monta URL do WhatsApp personalizada por artigo mantendo "vim pelo site" (usado por detectarOrigem no bot)
function buildArticleWhatsUrl(baseWhats, topicTitle) {
  const base = String(baseWhats || 'https://wa.me/5511995155021').split('?')[0];
  const cleanTopic = String(topicTitle || '').replace(/\s+/g, ' ').trim();
  const shortTopic = cleanTopic.length > 75 ? cleanTopic.slice(0, 72).replace(/\s+\S*$/, '') : cleanTopic;
  const text = shortTopic
    ? `Olá, vim pelo site após ler o artigo "${shortTopic}" e gostaria de tirar uma dúvida sobre o meu caso.`
    : 'Olá, vim pelo site e gostaria de tirar uma dúvida sobre o meu caso.';
  return `${base}?text=${encodeURIComponent(text)}`;
}

// Insere CTA discreto no meio do artigo (antes do 4º h2 ou do 3º em textos médios)
function injectMidArticleCta(htmlBody, ctaHtml) {
  const matches = [...htmlBody.matchAll(/<h2\b[^>]*>/gi)];
  if (matches.length < 3) return htmlBody;
  const targetIdx = matches.length >= 5 ? 3 : 2;
  const pos = matches[targetIdx].index;
  return `${htmlBody.slice(0, pos)}\n${ctaHtml}\n${htmlBody.slice(pos)}`;
}

// Template Base da Página (Cabeçalho, Rodapé, CSS do escritório)
function getHtmlTemplate(title, meta, canonical, bodyContent, constants, opts = {}) {
  const { ogImage, ogType = 'website', jsonLd, whatsUrl, fabLabel = 'Fale conosco' } = opts;
  const { CSS, JS, ZAP_SVG, NAP, FONTS } = constants;
  const WHATS = whatsUrl || constants.WHATS;
  // Imagem de compartilhamento: a do post (frontmatter image) ou a padrão do site
  const ogImg = ogImage ? `${constants.LANDING}${ogImage}` : `${constants.LANDING}/assets/og-lemes-advogados.jpg`;
  
  // Links do rodapé
  const footerLinksHtml = constants.PRACTICES.map(([slug, label]) => 
    `<a href="/${slug}/">${label}</a>`
  ).join('\n');

  // Extrai pares Pergunta/Resposta da seção de Perguntas Frequentes para Schema FAQPage
  const extraCss = `
    .prose h1, .prose h2, .prose h3 { margin-top: 2rem; margin-bottom: 1rem; text-transform: none; }
    .prose p { margin-bottom: 1.2rem; font-size: var(--s0); }
    .prose strong { font-weight: 700; color: var(--ink); }
    .prose ul, .prose ol { margin-bottom: 1.5rem; padding-left: 1.5rem; }
    .prose li { margin-bottom: 0.5rem; }
    .prose table { width: 100%; border-collapse: collapse; margin-block: 1.5rem; font-size: var(--s-1); }
    @media (max-width: 640px) { .prose table { display: block; overflow-x: auto; overflow-wrap: normal; } .prose table strong, .prose table a { overflow-wrap: normal; } .prose table th, .prose table td { padding: 0.5rem 0.4rem !important; font-size: 0.82rem; } }
    .prose th, .prose td { border: 1px solid var(--line); padding: 0.7rem 0.9rem; text-align: left; vertical-align: top; }
    .prose th { background: var(--paper2); font-weight: 700; color: var(--ink); }
    .art-cta { background: var(--paper2); border: 1px solid var(--line); border-left: 3px solid var(--gold); border-radius: var(--radius); padding: 1.35rem 1.5rem; margin-block: 2.2rem; display: flex; flex-direction: column; gap: 0.65rem; align-items: flex-start; }
    .art-cta__kicker { font-family: var(--ui); font-size: var(--s-1); font-weight: 600; letter-spacing: .12em; text-transform: uppercase; color: var(--gold-ink); margin: 0; }
    .art-cta__t { font-family: var(--display); font-size: var(--s1); font-weight: 600; color: var(--ink); line-height: 1.25; margin: 0; }
    .art-cta__p { color: var(--ink2); font-size: var(--s0); margin: 0 0 0.35rem; max-width: 60ch; }
    .fab span { display: inline; font-size: .92rem; }
    @media (max-width: 519px) { .fab { min-height: 3.1rem; padding: 0 1em; } }
  `;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${meta}">
<link rel="canonical" href="${canonical}">
<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">
<meta property="og:type" content="${ogType}">
<meta property="og:site_name" content="Lemes Advogados">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${meta}">
<meta property="og:url" content="${canonical}">
<meta property="og:locale" content="pt_BR">
<meta property="og:image" content="${ogImg}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
<meta name="theme-color" content="#1B2420">
<meta name="geo.region" content="BR-SP">
<meta name="geo.placename" content="São Paulo">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS}" media="print" onload="this.media='all'">
<noscript><link rel="stylesheet" href="${FONTS}"></noscript>
<script async src="https://www.googletagmanager.com/gtag/js?id=AW-993352616"></script>
<script>
 window.dataLayer = window.dataLayer || [];
 function gtag(){dataLayer.push(arguments);}
 gtag('js', new Date());
 gtag('config', 'AW-993352616');
 gtag('config', 'G-3YLQXJDLJE');
</script>
<script type="text/javascript">
    (function(c,l,a,r,i,t,y){
        c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
        t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
        y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
    })(window, document, "clarity", "script", "xe34fpdzej");
</script>
<style>
${CSS}
${extraCss}
</style>
</head>
<body>
<div class="top">
<header class="bar">
 <div class="wrap bar__in">
  <a class="brand" href="/" aria-label="Lemes Advogados — início"><img src="/assets/logo-claro.webp" alt="Lemes Advogados" width="373" height="157"></a>
  <nav class="nav" aria-label="Principal"><a href="/">Início</a><a href="/#areas">Áreas</a><a href="/noticias/">Notícias</a><a href="/#contato">Contato</a></nav>
  <a class="bar__phone" href="tel:${NAP.phone_tel}">${NAP.phone_display}</a>
  <a class="btn btn--line btn--sm" href="${WHATS}" target="_blank" rel="noopener">${ZAP_SVG} WhatsApp</a>
 </div>
</header>
</div>

<main>
  ${bodyContent}
</main>

<footer class="foot">
 <div class="wrap foot__grid">
  <div>
   <img class="foot__logo" src="/assets/logo-claro.webp" alt="Lemes Advogados" width="373" height="157" loading="lazy">
   <p style="margin-top:1rem">${NAP.name}. Advocacia em ${NAP.district}, ${NAP.city}. Atendimento pessoal e linguagem clara.</p>
  </div>
  <div>
   <h2 class="foot__t">Áreas de atuação</h2>
   ${footerLinksHtml}
  </div>
  <div>
   <h2 class="foot__t">Contato</h2>
   <a href="${WHATS}" target="_blank" rel="noopener">WhatsApp ${NAP.phone_display}</a>
   <a href="mailto:${NAP.email}">${NAP.email}</a>
   <p>${NAP.street}</p>
   <p>${NAP.district}, ${NAP.city}/${NAP.region} · ${NAP.cep}</p>
   <a href="https://www.linkedin.com/in/diego-henrique-lemes-8882b0/" target="_blank" rel="noopener">LinkedIn</a>
   <a href="https://www.instagram.com/lemesadvsp/" target="_blank" rel="noopener">Instagram</a>
  </div>
 </div>
 <div class="wrap">
  <p class="foot__legal">${NAP.name} · CNPJ ${NAP.cnpj} · Advogado responsável: ${NAP.lawyer} (${NAP.oab}).<br>
  Conteúdo de caráter exclusivamente informativo, em conformidade com o Código de Ética e Disciplina da OAB e o Provimento nº 205/2021. Não constitui oferta de serviços, captação de clientela nem promessa de resultado. Cada caso é analisado individualmente.</p>
 </div>
</footer>

<a class="fab" href="${WHATS}" target="_blank" rel="noopener" aria-label="Falar no WhatsApp">${ZAP_SVG}<span>${fabLabel}</span></a>

<script>
${JS}
</script>
</body>
</html>`;
}

async function main() {
  console.log("=== COMPILADOR DE NOTÍCIAS DO BLOG (site-lemes) ===");
  
  const constants = getSiteConstants();
  const noticiasDir = path.join(__dirname, 'noticias');
  const distDir = path.join(__dirname, 'dist');
  const distNoticiasDir = path.join(distDir, 'noticias');

  // Garantir existência de dist/noticias/
  await fs.mkdir(distNoticiasDir, { recursive: true });

  // Listar arquivos markdown da pasta noticias/
  let files;
  try {
    files = await fs.readdir(noticiasDir);
  } catch (e) {
    console.log("⚠️ Nenhuma notícia encontrada na pasta noticias/.");
    return;
  }

  const posts = [];

  for (const file of files) {
    if (!file.endsWith('.md')) continue;
    
    const filePath = path.join(noticiasDir, file);
    const slug = path.basename(file, '.md');
    const content = await fs.readFile(filePath, 'utf8');
    
    const { metadata, body } = parseMarkdownWithFrontmatter(content);
    
    const title = metadata.title || metadata.titulo || "Notícia · Lemes Advogados";
    const date = metadata.date || metadata.data || "";
    const category = metadata.category || metadata.categoria || "Geral";
    // Sem descrição no frontmatter: usa o primeiro parágrafo do texto (SEO)
    const firstPara = (body.split(/\n\s*\n/).find(b => b.trim() && !b.trim().startsWith('#')) || '').replace(/[*_`>\[\]]/g, '').trim();
    const summary = metadata.description || metadata.resumo || firstPara;

    posts.push({
      slug,
      title,
      date,
      updated: metadata.updated || date,
      category,
      summary,
      image: metadata.image || '',
      seoTitle: metadata.seo_title || '',
      noPerfil: metadata.perfil !== 'nao',
      tags: Array.isArray(metadata.tags) ? metadata.tags : [],
      bodyMarkdown: body
    });
  }

  function extractFaqFromMarkdown(md) {
    const idx = md.search(/^##\s+.*Perguntas\s+frequentes/im);
    if (idx === -1) return [];
    const sec = md.slice(idx);
    const items = [];
    const re = /^\*\*([^*\n]+\?)\*\*\s*\n+([\s\S]*?)(?=\n\*\*[^*\n]+\?\*\*|\n\[\[fecho\]\]|\n---|\n##\s|$)/gm;
    let m;
    while ((m = re.exec(sec)) !== null) {
      const q = m[1].trim();
      const a = m[2].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
      if (q && a) items.push({ q, a });
    }
    return items;
  }

  // Ordenar posts pela data (mais recentes primeiro)
  posts.sort((a, b) => b.date.localeCompare(a.date));

  // 1. GERAR PÁGINAS INDIVIDUAIS DE NOTÍCIA
  for (const post of posts) {
    const postDistDir = path.join(distNoticiasDir, post.slug);
    await fs.mkdir(postDistDir, { recursive: true });

    // Converter fechamento especial [[fecho]] se houver
    let bodyWithCta = post.bodyMarkdown;
    if (bodyWithCta.includes('[[fecho]]')) {
      bodyWithCta = bodyWithCta.replace('[[fecho]]', `<p class="eyebrow" style="margin-top: 3rem;">Lemes Advogados</p>`);
    }

    const articleWhats = buildArticleWhatsUrl(constants.WHATS, post.seoTitle || post.title);
    const midCtaHtml = `
        <aside class="art-cta" aria-label="Atendimento pelo WhatsApp">
          <p class="art-cta__kicker">Análise do seu caso</p>
          <p class="art-cta__t">Está passando por uma situação parecida?</p>
          <p class="art-cta__p">Cada caso depende do contrato e dos documentos. Se quiser tirar uma dúvida com o advogado antes de decidir o próximo passo, fale diretamente pelo WhatsApp.</p>
          <a class="btn btn--sm" data-loc="article_mid" href="${articleWhats}" target="_blank" rel="noopener">${constants.ZAP_SVG} Tirar dúvida no WhatsApp</a>
        </aside>`;

    let htmlBody = marked(bodyWithCta);
    // Personaliza links genéricos do WhatsApp dentro do texto do artigo
    htmlBody = htmlBody.replace(
      /<a href="https:\/\/wa\.me\/5511995155021[^"]*">/g,
      `<a data-loc="article_inline" href="${articleWhats}" target="_blank" rel="noopener">`
    );
    htmlBody = injectMidArticleCta(htmlBody, midCtaHtml);
    const formattedDate = formatBrazilianDate(post.date);

    const pageContentHtml = `
      <section class="section wrap" style="max-width: 800px; margin-inline: auto; padding-top: 2rem;">
        <p class="eyebrow" style="margin-bottom: 0.5rem;">Decisões & Notícias · ${post.category}</p>
        <h1 style="font-size: var(--s3); margin-bottom: 1.5rem; text-transform: none; line-height: 1.1;">${post.title}</h1>
        <div style="font-family: var(--mono); font-size: var(--s-1); color: var(--muted); margin-bottom: 2.5rem; border-bottom: 1px solid var(--line); padding-bottom: 1rem;">
          Por <a href="/${constants.PERFIL_SLUG}/" rel="author" style="color: var(--gold-ink); font-weight: 600;">${constants.NAP.lawyer}</a>, ${constants.NAP.oab} · Publicado em ${formattedDate}${post.updated !== post.date ? ` · Atualizado em ${formatBrazilianDate(post.updated)}` : ''}
        </div>
        ${post.image ? `<img src="${post.image}" alt="${post.title}" width="1200" height="630" style="width:100%;height:auto;border-radius:var(--radius);margin-bottom:2.5rem;">` : ''}
        <article class="prose" style="font-size: var(--s0); line-height: 1.7; font-family: var(--body);">
          ${htmlBody}
        </article>
        
        <!-- Bloco CTA de rodapé da notícia -->
        <div style="background: var(--paper2); border: 1px solid var(--line); border-radius: var(--radius); padding: clamp(1.5rem, 4vw, 2.5rem); margin-block: 4rem; display: flex; flex-direction: column; gap: 1rem; align-items: flex-start; clear: both;">
          <h2 style="font-family: var(--display); font-size: var(--s1); font-weight: 600; margin-top: 0;">Ficou com alguma dúvida?</h2>
          <p style="color: var(--ink2); font-size: var(--s0); margin-bottom: 0.5rem; max-width: 60ch;">Se você se identificou com este caso e deseja entender melhor os seus direitos, entre em contato direto com a nossa equipe.</p>
          <a class="btn" data-loc="article_footer" href="${articleWhats}" target="_blank" rel="noopener">${constants.ZAP_SVG} Falar com o Advogado</a>
        </div>
      </section>
    `;

    const canonical = `${constants.LANDING}/noticias/${post.slug}/`;
    // Título do Google: seo_title do frontmatter (curto, com a busca) ou o título do post
    const tituloSeo = post.seoTitle || post.title;
    const blogPosting = {
      '@type': 'BlogPosting',
      '@id': `${canonical}#article`,
      headline: post.title,
      description: cortarMeta(post.summary),
      datePublished: post.date,
      dateModified: post.updated,
      inLanguage: 'pt-BR',
      articleSection: post.category,
      ...(post.tags.length ? { keywords: post.tags.join(', ') } : {}),
      mainEntityOfPage: canonical,
      image: `${constants.LANDING}${post.image || '/assets/og-lemes-advogados.jpg'}`,
      author: {
        '@type': 'Person',
        '@id': `${constants.LANDING}/#diego`,
        name: constants.NAP.lawyer,
        jobTitle: 'Advogado',
        identifier: constants.NAP.oab,
        url: constants.PERFIL
      },
      publisher: { '@type': 'LegalService', name: 'Lemes Advogados', url: `${constants.LANDING}/`, logo: `${constants.LANDING}/assets/logo-claro.png` }
    };
    const breadcrumbList = {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Início', item: `${constants.LANDING}/` },
        { '@type': 'ListItem', position: 2, name: 'Notícias', item: `${constants.LANDING}/noticias/` },
        { '@type': 'ListItem', position: 3, name: post.title, item: canonical }
      ]
    };
    const faqItems = extractFaqFromMarkdown(post.bodyMarkdown);
    const graph = [blogPosting, breadcrumbList];
    if (faqItems.length) {
      graph.push({
        '@type': 'FAQPage',
        mainEntity: faqItems.map(({ q, a }) => ({
          '@type': 'Question',
          name: q,
          acceptedAnswer: { '@type': 'Answer', text: a }
        }))
      });
    }
    const jsonLd = { '@context': 'https://schema.org', '@graph': graph };
    const fullPageHtml = getHtmlTemplate(
      (tituloSeo.length + 18 <= 60 ? `${tituloSeo} | Lemes Advogados` : tituloSeo),
      cortarMeta(post.summary),
      canonical,
      pageContentHtml,
      constants,
      { ogImage: post.image, ogType: 'article', jsonLd, whatsUrl: articleWhats, fabLabel: 'WhatsApp' }
    );

    await fs.writeFile(path.join(postDistDir, 'index.html'), fullPageHtml, 'utf8');
    console.log(`✅ Post compilado em: dist/noticias/${post.slug}/index.html`);
  }

  // 2. GERAR PÁGINA DE ÍNDICE (/noticias/index.html)
  const listHtml = posts.map(post => {
    const formattedDate = formatBrazilianDate(post.date);
    return `
      <div style="border-bottom: 1px solid var(--line2); padding-bottom: 2.5rem; margin-bottom: 2.5rem;">
        <span class="eyebrow" style="font-size: var(--s-1); color: var(--muted); display: block; margin-bottom: 0.6rem;">${post.category} · ${formattedDate}</span>
        <h2 style="font-size: var(--s2); margin-bottom: 0.8rem; text-transform: none; line-height: 1.2;">
          <a href="/noticias/${post.slug}/" style="text-decoration: none; color: inherit;">${post.title}</a>
        </h2>
        <p style="color: var(--ink2); font-size: var(--s0); line-height: 1.6; margin-bottom: 1.2rem; max-width: 75ch;">${post.summary}</p>
        <a href="/noticias/${post.slug}/" style="font-family: var(--mono); font-size: var(--s-1); font-weight: 700; text-decoration: none; color: var(--gold-ink);">Ler artigo &rarr;</a>
      </div>
    `;
  }).join('\n');

  const indexContentHtml = `
    <section class="section wrap" style="max-width: 850px; margin-inline: auto; padding-top: 2rem;">
      <p class="eyebrow" style="margin-bottom: 0.5rem;">Informativo</p>
      <h1 style="font-size: var(--s4); margin-bottom: 1rem; line-height: 1.05;">NOTÍCIAS & DECISÕES</h1>
      <p class="lead" style="margin-bottom: 4rem;">Artigos e esclarecimentos sobre direitos do consumidor, família, inventário, trabalho, imóveis e bancos, assinados por <a href="/${constants.PERFIL_SLUG}/">${constants.NAP.lawyer}</a>.</p>
      
      <div>
        ${listHtml || '<p style="color: var(--muted);">Nenhuma publicação cadastrada até o momento.</p>'}
      </div>
    </section>
  `;

  const indexCanonical = `${constants.LANDING}/noticias/`;
  const indexPageHtml = getHtmlTemplate(
    `Blog e Notícias | Lemes Advogados`,
    `Acompanhe as principais notícias do escritório Lemes Advogados, decisões do escritório e artigos de utilidade jurídica.`,
    indexCanonical,
    indexContentHtml,
    constants
  );

  await fs.writeFile(path.join(distNoticiasDir, 'index.html'), indexPageHtml, 'utf8');
  console.log(`✅ Índice do Blog compilado em: dist/noticias/index.html`);

  // 2b. PERFIL DO ADVOGADO (/diego-henrique-lemes/): lista sozinho os artigos do blog.
  // Artigo com `perfil: "nao"` no frontmatter fica fora da lista.
  const doPerfil = posts.filter(p => p.noPerfil);
  const grupos = new Map();
  for (const p of doPerfil) grupos.set(p.category, [...(grupos.get(p.category) || []), p]);
  const artigosHtml = [...grupos].map(([cat, ps]) => `<h3>${cat}</h3><ul>${ps.map(p => `<li><a href="/noticias/${p.slug}/">${p.title}</a></li>`).join('')}</ul>`).join('\n');
  const areasHtml = constants.PRACTICES.map(([sl, l]) => `<a href="/${sl}/">${l}</a>`).join(', ');
  const N = constants.NAP;
  const perfilHtml = `
    <section class="section wrap" style="max-width: 850px; margin-inline: auto; padding-top: 2rem;">
      <p class="eyebrow">Perfil profissional</p>
      <h1 style="font-size: var(--s3); margin-block: .5rem 1.5rem; line-height: 1.1;">${N.lawyer}</h1>
      <img src="/assets/diego-lemes-advogado-360.webp" alt="${N.lawyer}, advogado em São Paulo" width="360" height="360" style="width: 200px; height: auto; border-radius: var(--radius); margin-bottom: 1.5rem;">
      <div class="prose">
        <p><strong>${N.lawyer}</strong> é advogado em São Paulo, inscrito na ${N.oab}, e fundador da <a href="/">${N.name}</a> (Lemes Advogados), com escritório em ${N.district}.</p>
        <h2>Formação e trajetória</h2>
        <p>${constants.BIO}</p>
        <h2>Áreas de atuação</h2>
        <p>${areasHtml}.</p>
        <h2>Dados profissionais</h2>
        <ul>
          <li>Inscrição: ${N.oab}, que pode ser conferida no <a href="https://cna.oab.org.br/" target="_blank" rel="noopener">Cadastro Nacional dos Advogados</a></li>
          <li>Escritório: ${N.name}, CNPJ ${N.cnpj}</li>
          <li>Endereço: ${N.street}, ${N.district}, ${N.city}/${N.region}, CEP ${N.cep}</li>
          <li>Contato: ${N.phone_display} e <a href="mailto:${N.email}">${N.email}</a></li>
          <li><a href="${constants.PERSON.sameAs[0]}" target="_blank" rel="noopener me">LinkedIn</a></li>
        </ul>
        <h2>Artigos publicados</h2>
        ${artigosHtml}
      </div>
    </section>`;
  const perfilLd = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'ProfilePage', '@id': `${constants.PERFIL}#pagina`, url: constants.PERFIL, inLanguage: 'pt-BR', name: `${N.lawyer}, advogado`, mainEntity: { '@id': constants.PERSON['@id'] } },
    { ...constants.PERSON, worksFor: { '@type': 'LegalService', '@id': `${constants.LANDING}/#escritorio`, name: N.name, url: `${constants.LANDING}/` } }
  ] };
  await fs.mkdir(path.join(distDir, constants.PERFIL_SLUG), { recursive: true });
  await fs.writeFile(path.join(distDir, constants.PERFIL_SLUG, 'index.html'), getHtmlTemplate(
    `${N.lawyer} | Advogado ${N.oab}`,
    `Perfil de ${N.lawyer}, advogado em São Paulo (${N.oab}): formação, áreas de atuação, dados do escritório e artigos publicados.`,
    constants.PERFIL, perfilHtml, constants, { ogType: 'profile', jsonLd: perfilLd }), 'utf8');
  console.log(`✅ Perfil compilado com ${doPerfil.length} artigos`);

  // 3. ATUALIZAR O SITEMAP.XML PARA INCLUIR AS NOTÍCIAS
  try {
    const sitemapPath = path.join(distDir, 'sitemap.xml');
    let sitemapContent = await fs.readFile(sitemapPath, 'utf8');
    
    // Ler o sitemap original e inserir antes de </urlset>
    const today = new Date().toISOString().split('T')[0];
    
    let newsUrls = '';
    // Índice
    newsUrls += `  <url>\n    <loc>${constants.LANDING}/noticias/</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>\n`;
    
    // Posts
    for (const post of posts) {
      newsUrls += `  <url>\n    <loc>${constants.LANDING}/noticias/${post.slug}/</loc>\n    <lastmod>${post.updated}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>\n`;
    }

    if (sitemapContent.includes('</urlset>')) {
      sitemapContent = sitemapContent.replace('</urlset>', `${newsUrls}</urlset>`);
      await fs.writeFile(sitemapPath, sitemapContent, 'utf8');
      console.log(`✅ Sitemap.xml atualizado com os links das notícias.`);
    }
  } catch (e) {
    console.warn(`[Aviso] Falha ao injetar links de notícias no sitemap: ${e.message}`);
  }

  console.log(`🎉 COMPILAÇÃO DO BLOG FINALIZADA COM SUCESSO!\n`);
}

main().catch(err => {
  console.error("❌ Erro fatal na compilação do blog:", err.message);
  process.exit(1);
});
