# MyMSS

Seu WhatsApp com outra cara, no Android ou no computador. Só você instala: para as outras pessoas, você continua aparecendo no WhatsApp de sempre, com o seu número. É grátis e roda no seu próprio aparelho.

> **Leia antes:** isto usa a [Baileys](https://github.com/WhiskeySockets/Baileys), uma biblioteca **não oficial**. Usar clientes não oficiais vai contra os termos do WhatsApp, e **seu número pode ser bloqueado**. Se ele for importante, teste antes com outro chip. Não use para mensagens em massa.

## No Android

1. Instale o [Termux pelo F-Droid](https://f-droid.org/packages/com.termux/).
2. Abra o Termux, cole e dê Enter:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/matheusasturofc-del/MyMSS/HEAD/android.sh | bash
   ```
3. Digite `mymss`. O navegador abre sozinho.
4. Siga a tela para vincular o Google Drive (uma vez só) e depois para conectar o WhatsApp por código.
5. Em **Ajustes → Avisos de mensagem**, ligue os avisos.

Deixe o Termux aberto em segundo plano e, nas configurações do Android, libere a bateria dele ("sem restrições"). Para fechar, use Ctrl+C no Termux e espere guardar. Para atualizar: `mymss atualizar`.

O WhatsApp precisa continuar instalado, mas pode ficar silenciado e fora da tela inicial. Deixe ligadas só as notificações de chamadas.

## No computador

1. Instale o [Node.js](https://nodejs.org) (versão LTS, 22.13 ou mais nova) e baixe esta pasta.
2. Dê dois cliques em `iniciar-windows.bat` (Windows) ou `iniciar-mac-linux.command` (Mac).
3. No celular: WhatsApp → **Aparelhos conectados** → **Conectar um aparelho** → aponte para o QR code.

## O que funciona

- Texto, fotos, vídeos, áudio de voz, documentos, figurinhas, localização, contatos e enquetes
- ✓✓, digitando, online, responder, reagir, encaminhar, editar, apagar para todos, favoritar, fixar, temporárias
- Grupos: criar, membros, admins, permissões, link de convite, menções
- Status: ver, responder e publicar
- Arquivar, silenciar, buscar, exportar, bloquear, contatos, privacidade, tema claro e escuro
- O que você escreve sem internet sai sozinho quando a conexão volta

## O que não funciona

- **Ligações:** o MyMSS avisa quem está ligando e deixa recusar, mas atender e ligar é só no WhatsApp.
- **Visualização única recebida:** abre só no WhatsApp.
- **Conversas antigas:** vem o que o WhatsApp manda ao conectar. O botão no topo da conversa pede mais ao celular.
- **Canais e comunidades** não aparecem.
- GIFs e vídeos que não são MP4 vão como documento.
- O WhatsApp precisa continuar instalado no celular. Abra de vez em quando: o WhatsApp desconecta aparelhos sem uso.
- Os avisos dependem de o MyMSS continuar rodando.

## Seus dados

**No Android (modo Google Drive):** conversas, fotos e áudios ficam na pasta MyMSS do seu Drive e, com o MyMSS aberto, na memória. No aparelho ficam só o programa e as chaves de acesso (WhatsApp, Drive e avisos). Os arquivos que você abre ou envia passam por uma pasta temporária, que se esvazia sozinha. O MyMSS só enxerga no Drive os arquivos que ele mesmo criou. A cópia não é cifrada: quem entra na sua conta Google consegue ler.

- As conversas são guardadas a cada minuto. Se o Android fechar o Termux à força, esse último minuto pode faltar no MyMSS, mas continua no WhatsApp.
- O próprio WhatsApp guarda as conversas dele no celular. O MyMSS não muda isso.
- Para usar o Drive no computador, inicie com `MYMSS_DRIVE=1`.

**No computador (modo padrão):** tudo fica na pasta `data/`.

**Nunca mande a pasta `data/` para ninguém:** quem tiver uma cópia entra no seu WhatsApp. O MyMSS só abre no próprio aparelho e com a chave que o atalho usa.

Para sair: Ajustes → **Desconectar o MyMSS**, ou, no WhatsApp, em Aparelhos conectados.

## Se parar de conectar

O WhatsApp muda de tempos em tempos. No Android: `mymss atualizar`. No computador: `npm install baileys@latest`. Para ver detalhes do erro, rode com `DEBUG_WA=1` (a saída pode conter dados das suas conversas).

## Testes

```bash
npm test            # servidor, com um WhatsApp de mentira
npm run test:e2e    # tela no navegador (precisa do Playwright)
```

Código: `server/wa.js` (ligação com o WhatsApp), `server/cloud.js` (Google Drive), `server/routes.js` (API), `server/store.js` (banco SQLite) e `public/` (tela, sem etapa de build).
