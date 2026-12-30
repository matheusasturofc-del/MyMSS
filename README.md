# MyMSS

Seu WhatsApp no computador, com outra cara. Só você instala: para as outras pessoas, você continua aparecendo no WhatsApp de sempre, com o seu número. É grátis e roda no seu próprio computador.

> **Leia antes:** isto usa a [Baileys](https://github.com/WhiskeySockets/Baileys), uma biblioteca **não oficial**. Usar clientes não oficiais vai contra os termos do WhatsApp, e **seu número pode ser bloqueado**. Se ele for importante, teste antes com outro chip. Não use para mensagens em massa.

## Como usar

1. Instale o [Node.js](https://nodejs.org) (versão LTS, 22.13 ou mais nova).
2. Baixe esta pasta para o computador.
3. Abra com dois cliques: `iniciar-windows.bat` no Windows ou `iniciar-mac-linux.command` no Mac. No terminal: `npm install` e `npm start`.
4. No celular: WhatsApp → **Aparelhos conectados** → **Conectar um aparelho** → aponte para o QR code da tela.

Depois disso é só abrir de novo: não precisa ler o código outra vez. Deixe a janela preta aberta enquanto usa.

## O que funciona

- Texto, fotos, vídeos, áudio de voz, documentos, figurinhas, localização, contatos e enquetes
- ✓✓, digitando, online, responder, reagir, encaminhar, editar, apagar para todos, favoritar, fixar, temporárias
- Grupos: criar, membros, admins, permissões, link de convite, menções
- Status: ver, responder e publicar
- Arquivar, silenciar, buscar, exportar, bloquear, contatos, privacidade, tema claro e escuro
- O que você escreve sem internet sai sozinho quando a conexão volta

## O que não funciona

- **Ligações:** o MyMSS avisa quem está ligando e deixa recusar, mas atender e ligar é só no celular.
- **Visualização única recebida:** abre só no celular.
- **Conversas antigas:** vem o que o WhatsApp manda ao conectar. O botão no topo da conversa pede mais ao celular.
- **Canais e comunidades** não aparecem.
- GIFs e vídeos que não são MP4 vão como documento.
- O WhatsApp precisa continuar instalado no celular. Com ele muito tempo sem internet, o computador é desconectado.
- Notificações só com o MyMSS aberto no navegador.

## Seus dados

Conversas e a chave de acesso à sua conta ficam na pasta `data/`. **Não mande essa pasta para ninguém:** quem tiver uma cópia entra no seu WhatsApp. O MyMSS só abre neste computador (`localhost`), mas qualquer pessoa que use o seu usuário nele consegue ler as conversas.

Para sair: Ajustes → **Desconectar este computador**. Ou, pelo celular, em Aparelhos conectados.

## Se parar de conectar

O WhatsApp muda de tempos em tempos. Atualize com `npm install baileys@latest` e abra de novo. Para ver detalhes do erro, rode com `DEBUG_WA=1` (a saída pode conter dados das suas conversas).

## Testes

```bash
npm test            # servidor, com um WhatsApp de mentira
npm run test:e2e    # tela no navegador (precisa do Playwright)
```

Código: `server/wa.js` (ligação com o WhatsApp), `server/routes.js` (API), `server/store.js` (banco SQLite) e `public/` (tela, sem etapa de build).
