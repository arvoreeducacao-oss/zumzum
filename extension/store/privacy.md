# Privacy policy of the ZumZum browser extension

_Last updated: 31 December 2026. [Em português](#política-de-privacidade-da-extensão-zumzum)._

ZumZum is an open-source meeting recorder and notebook that each team runs on its own server. The extension puts the name of who spoke on each line of the Google Meet calls you record with it.

## In short

- The extension talks to one server only: the ZumZum whose address you typed. We, the people who write the extension, receive nothing.
- Names, captions and chat leave the call only while you are recording with ZumZum.
- It never collects audio, video, your screen, your browsing history or passwords.
- There is no analytics, no advertising and no sale of data.

## What it sends to your server

While your account is recording a Google Meet call:

- the name of who is speaking, as Meet shows it, the id of that participant in the call, and when they started and stopped;
- the text of the Meet captions, with the name of who spoke. The extension turns the captions on, keeps them hidden, and turns them off when the recording stops;
- the author, the time and the text of the messages in the call chat;
- the code of the call, the `abc-defg-hij` in its address.

While you are in a call and nothing records, it sends only the code of the call, every 4 seconds, to ask whether your account is recording. Outside Google Meet it reads nothing.

When you type an address, the extension asks the browser for permission to reach it and asks that address one question, with no login, to check that it is a ZumZum. If it is not, the permission is given back.

## What stays in the browser

- The address of your ZumZum.
- The key your ZumZum gave the extension when you connected it, and your e-mail there. Disconnecting, or changing the address, erases them.
- For up to 2 minutes, who spoke and when, waiting to know whether you are recording.

## What happens on your server

The server belongs to your team or company, and its own policy covers what it does with the meetings: how long they are kept, who can open them, and which AI service writes the notes. The person who recorded a meeting can delete it there. A standard ZumZum keeps the times of who spoke for 30 days.

## Telling the people in the call

If you turn on the consent notice in ZumZum, the extension writes that notice in the call chat once per recording. Without it, it is up to you to tell the people in the call that you are recording.

## Limited use

The use of information received from Google Chrome APIs follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. The data is used only to name the lines of the meetings you record. Nobody uses it for advertising or credit, and nobody sells it.

## Questions

Open an issue at [github.com/arvoreeducacao-oss/zumzum](https://github.com/arvoreeducacao-oss/zumzum/issues). For a security problem, use "Report a vulnerability" in the Security tab. For your meetings, talk to whoever runs your ZumZum.

---

# Política de privacidade da extensão ZumZum

_Atualizada em 31 de dezembro de 2026._

O ZumZum é um gravador e caderno de reuniões de código aberto que cada equipe instala no próprio servidor. A extensão põe o nome de quem falou em cada fala das reuniões do Google Meet que você grava com ele.

## Em resumo

- A extensão só conversa com um servidor: o ZumZum cujo endereço você informou. Quem escreve a extensão não recebe nada.
- Nomes, legenda e chat só saem da reunião enquanto você grava com o ZumZum.
- Ela nunca coleta áudio, vídeo, a sua tela, o histórico de navegação nem senhas.
- Não há análise de uso, publicidade nem venda de dados.

## O que ela manda ao seu servidor

Enquanto a sua conta grava uma reunião do Google Meet:

- o nome de quem está falando, como aparece no Meet, o identificador dessa pessoa na chamada e a hora em que ela começou e parou de falar;
- o texto da legenda do Meet, com o nome de quem falou. A extensão liga a legenda, deixa a legenda escondida e a desliga quando a gravação para;
- o autor, o horário e o texto das mensagens do chat da reunião;
- o código da reunião, o `abc-defg-hij` do endereço.

Quando você está numa reunião e nada está sendo gravado, ela manda só o código da reunião, a cada 4 segundos, para perguntar se a sua conta está gravando. Fora do Google Meet, ela não lê nada.

Quando você informa um endereço, a extensão pede ao navegador permissão para acessá-lo e faz uma pergunta a ele, sem login, para conferir se é um ZumZum. Se não for, ela devolve a permissão.

## O que fica no navegador

- O endereço do seu ZumZum.
- A chave que o seu ZumZum deu à extensão quando você a conectou, e o seu e-mail nele. Desconectar ou trocar o endereço apaga os dois.
- Por até 2 minutos, quem falou e quando, à espera de saber se você está gravando.

## O que acontece no seu servidor

O servidor é da sua equipe ou empresa, e a política dela diz o que é feito com as reuniões: por quanto tempo ficam guardadas, quem pode abrir e qual serviço de inteligência artificial escreve as notas. Quem gravou uma reunião pode apagá-la ali. Um ZumZum padrão guarda por 30 dias os horários de quem falou.

## O aviso a quem está na reunião

Se você liga o aviso de consentimento no ZumZum, a extensão escreve esse aviso no chat da reunião uma vez por gravação. Sem ele, cabe a você avisar quem está na reunião.

## Uso limitado

O uso das informações recebidas das APIs do Google Chrome segue a [política de dados do usuário da Chrome Web Store](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), inclusive as regras de uso limitado. Os dados servem só para pôr nome nas falas das reuniões que você grava. Ninguém os usa para publicidade ou crédito, e ninguém os vende.

## Dúvidas

Abra uma issue em [github.com/arvoreeducacao-oss/zumzum](https://github.com/arvoreeducacao-oss/zumzum/issues). Para um problema de segurança, use "Report a vulnerability" na aba Security. Sobre as suas reuniões, fale com quem cuida do seu ZumZum.
