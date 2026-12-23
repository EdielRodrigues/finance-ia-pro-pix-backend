# Agendador Cloudflare — FINANCES (preparação)

Este Worker separado chama o backend Node já existente no Render. Não é parte do IPTV ou Assistente IA Pro. O script de cobrança, consentimentos, Pix e travas do Firebase permanecem inalterados.

## Etapa 1: somente simulação
- Publicar os arquivos do backend após revisão. O endpoint retorna 503 até existir um token dedicado.
- Render: adicionar FINANCES_CRON_TOKEN (segredo aleatório com pelo menos 32 caracteres; ideal 32 bytes em hex). FINANCES_CF_LIVE deve permanecer ausente ou false. Não substituir as variáveis existentes.
- Cloudflare Workers: criar finances-whatsapp-agendador pelo diretório cloudflare-scheduler, plano Free. Configurar FINANCES_CRON_TOKEN como **Secret** com o mesmo valor. Não enviar o segredo por chat nem colocar no GitHub.
- O wrangler.toml contém o cron 7 * * * * e FINANCES_CRON_MODE=dry. O Worker não tem rota pública. Conferir a primeira execução: o endpoint retorna somente os totais agregados, accepted deve ser 0, sem mensagens novas. Aguardar pelo menos duas execuções e verificar horário/limites do plano.
- O Render gratuito pode hibernar e ter início a frio; o Worker aguarda a resposta (limite 5 min), não reenvia automaticamente. O tempo e as cotas dependem dos planos atuais.

## Etapa 2: ativação real separadamente (não executar automaticamente)
Depois de confirmar autorização, templates e resultados: desligar os disparos reais no GitHub Actions (variável MONTHLY_WHATSAPP_ENABLED=false) e aguardar acabar qualquer execução ao vivo. Confirmar que o GitHub só simula. Depois ativar FINANCES_CF_LIVE=true no Render e aplicar a alteração, e por último alterar FINANCES_CRON_MODE para live na Cloudflare. Nunca ativar os dois agendadores reais juntos. A trava diária já existente continua valendo para evitar duplicidade, inclusive em caso de interrupção.
Para voltar: desativar primeiro a Cloudflare (mode=dry e FINANCES_CF_LIVE=false), esperar qualquer execução terminar, e só então reativar o GitHub. Não limpar travas de revisão.

## Testes locais, sem rede
Na raiz do backend: node --test cloudflare-cron-route.test.js
No diretório cloudflare-scheduler: npm test (sem instalar dependências para os testes).
Não execute o modo real durante a revisão. O teste real de R$ 1,00 criado por Ediel é acompanhado separadamente; não modificar esse cadastro durante este preparo.
