# MyMSS

Mensageiro completo que usa o **número de telefone completo** (país + DDD + número) como identidade. Funciona no navegador e pode ser instalado no celular e no computador (PWA).

## Rodar

Precisa do Node 22.13 ou mais novo.

```bash
npm install
npm start          # http://localhost:3000
```

Sem configuração, o app roda em **modo de teste**: o código de acesso aparece na tela, sem SMS. Para conversar consigo mesmo, abra uma janela normal e uma anônima com dois números.

## O que tem

- **Conta:** código por SMS, PIN em duas etapas, vários aparelhos, troca de número, exclusão da conta
- **Conversas:** texto formatado, emojis, figurinhas, fotos, vídeos, documentos, áudio de voz (velocidade 1×/1,5×/2×), localização, contatos, enquetes, visualização única
- **Mensagens:** ✓ enviada, ✓✓ entregue, ✓✓ azul lida, digitando/gravando, responder, reagir, encaminhar, editar (15 min), apagar para todos (60 h), favoritar, fixar, temporárias, busca, fila offline
- **Grupos:** admins, permissões, link de convite, menções, até 1024 pessoas
- **Chamadas:** voz e vídeo, individuais e em grupo (até 8), compartilhamento de tela
- **Status** de 24 horas com visualizações e respostas
- **Organização:** fixar, arquivar, silenciar, não lidas, exportar, importar contatos (.vcf ou agenda do Android)
- **Privacidade:** visto por último, foto, recado, grupos, confirmação de leitura, bloqueio
- Notificações push, tema claro/escuro, fundos

## Colocar no ar

Copie `.env.example` para `.env` e preencha:

1. **HTTPS** é obrigatório para microfone, câmera e notificações. Use um proxy como o Caddy (`seu-dominio.com { reverse_proxy localhost:3000 }`) e defina `NODE_ENV=production`, `PUBLIC_URL` e `TRUST_PROXY=1`.
2. **SMS:** `SMS_PROVIDER=twilio` e as três variáveis `TWILIO_*`. Nunca publique com `screen`: qualquer um entraria com qualquer número.
3. **TURN:** sem um servidor TURN (ex.: coturn), parte das chamadas em 4G e redes de empresa não conecta.
4. **Backup** da pasta `data/`: banco, arquivos e chaves das notificações.

Rode **um único processo**: presença e chamadas ficam em memória.

## Limites

- **Não há criptografia de ponta a ponta.** Quem administra o servidor consegue ler as mensagens. As chamadas são criptografadas entre os aparelhos pelo WebRTC.
- Não conversa com contas do WhatsApp: todos precisam entrar no MyMSS.
- Não tem canais, comunidades, listas de transmissão, pagamentos, localização em tempo real nem prévia de links.
- Com o app fechado, a chamada chega como notificação, não como tela de ligação.

## Testes

```bash
npm test                      # API e WebSocket
npm run test:e2e              # navegador (precisa do Playwright)
node test/e2e.mjs chamadas    # um cenário: conversa, chamadas ou grupo
```

Código: `server/` (Express, WebSocket, SQLite) e `public/` (JavaScript puro, sem etapa de build).
