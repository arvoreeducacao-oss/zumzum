ALTER TABLE templates ADD COLUMN thermometer boolean NOT NULL DEFAULT false;

INSERT INTO templates (id, owner_id, folder_id, name, context, sections, title_keywords, builtin, is_default, thermometer)
VALUES
  (
    '00000000-0000-4000-8000-000000000003',
    NULL,
    NULL,
    'Conversa com parceiro',
    'Conversa com alguém de fora do time com quem existe uma relação contínua: um parceiro, um cliente ou um fornecedor. O que importa é o que a outra parte trouxe, o que a incomoda e o que pode estragar a relação se ninguém agir.',
    '[
      {"title": "O que a outra parte trouxe", "instruction": "Os assuntos, pedidos e notícias que a outra parte trouxe, na ordem em que apareceram, com as palavras dela quando forem importantes."},
      {"title": "Combinados", "instruction": "O que cada lado ficou de fazer. Comece pelo nome da pessoa em negrito e inclua o prazo quando ele foi dito."},
      {"title": "Ficou em aberto", "instruction": "Perguntas e pedidos que terminaram sem resposta, sem dono ou sem prazo."}
    ]'::jsonb,
    '{parceiro,parceria}',
    true,
    false,
    true
  )
ON CONFLICT (id) DO NOTHING;
