import plistlib
import subprocess
import sys
import uuid
from pathlib import Path

NAME = "Mandar pro Aveia"
CODE_PROMPT = "Cole o código que o Aveia mostrou em Configurações › Celular."
CODE_FILE = "aveia-codigo.txt"
CODE_MARK = "#"
CLEARED_CODE = "apagado"
EXPIRED_CODE_MARK = "Token"
EXPIRED_CODE_MESSAGE = "O código não vale mais. Copie um código novo no Aveia, em Configurações › Celular, e mande de novo."
FAILURE_TITLE = "Não deu para mandar"
SENT_TITLE = "Mandado pro Aveia"
SENT_BODY = "A nota aparece no início em alguns minutos, com o resumo."


def new_id():
    return str(uuid.uuid4()).upper()


def output(action_id, name):
    return {"Type": "ActionOutput", "OutputUUID": action_id, "OutputName": name}


def attachment(value):
    return {"Value": value, "WFSerializationType": "WFTextTokenAttachment"}


def text_with(before, value, after):
    return {
        "Value": {"string": f"{before}￼{after}", "attachmentsByRange": {f"{{{len(before)}, 1}}": value}},
        "WFSerializationType": "WFTextTokenString",
    }


def plain(value):
    return {"Value": {"string": value, "attachmentsByRange": {}}, "WFSerializationType": "WFTextTokenString"}


def action(identifier, parameters):
    return {"WFWorkflowActionIdentifier": f"is.workflow.actions.{identifier}", "WFWorkflowActionParameters": parameters}


def build():
    code, parts, origin, token, response, link, message = (new_id() for _ in range(7))
    stored_file, stored, asked, saved_code, reset_code = (new_id() for _ in range(5))
    branch, ask_branch, expired_branch = new_id(), new_id(), new_id()
    shortcut_input = {"Type": "ExtensionInput"}
    actions = [
        action("documentpicker.open", {"UUID": stored_file, "WFGetFilePath": plain(CODE_FILE), "WFFileErrorIfNotFound": False, "WFShowFilePicker": False}),
        action("gettext", {"UUID": stored, "WFTextActionText": text_with("", output(stored_file, "Arquivo"), "")}),
        action("conditional", {"GroupingIdentifier": ask_branch, "WFControlFlowMode": 0, "WFCondition": 99, "WFConditionalActionString": CODE_MARK, "WFInput": {"Type": "Variable", "Variable": attachment(output(stored, "Texto"))}}),
        action("gettext", {"WFTextActionText": text_with("", output(stored, "Texto"), "")}),
        action("conditional", {"GroupingIdentifier": ask_branch, "WFControlFlowMode": 1}),
        action("ask", {"UUID": asked, "WFAskActionPrompt": CODE_PROMPT, "WFInputType": "Text", "WFAskActionDefaultAnswer": text_with("", {"Type": "Clipboard"}, "")}),
        action("documentpicker.save", {"UUID": saved_code, "WFInput": attachment(output(asked, "Entrada Fornecida")), "WFAskWhereToSave": False, "WFFileDestinationPath": plain(CODE_FILE), "WFSaveFileOverwrite": True}),
        action("gettext", {"WFTextActionText": text_with("", output(asked, "Entrada Fornecida"), "")}),
        action("conditional", {"GroupingIdentifier": ask_branch, "WFControlFlowMode": 2, "UUID": code}),
        action("text.split", {"UUID": parts, "WFTextSeparator": "Custom", "WFTextCustomSeparator": "#", "text": attachment(output(code, "Resultado do Se"))}),
        action("getitemfromlist", {"UUID": origin, "WFItemSpecifier": "First Item", "WFInput": attachment(output(parts, "Texto Dividido"))}),
        action("getitemfromlist", {"UUID": token, "WFItemSpecifier": "Last Item", "WFInput": attachment(output(parts, "Texto Dividido"))}),
        action(
            "downloadurl",
            {
                "UUID": response,
                "WFURL": text_with("", output(origin, "Item da Lista"), "/api/app/recordings"),
                "WFHTTPMethod": "POST",
                "WFHTTPBodyType": "File",
                "WFRequestVariable": attachment(shortcut_input),
                "ShowHeaders": True,
                "WFHTTPHeaders": {
                    "Value": {
                        "WFDictionaryFieldValueItems": [
                            {"WFItemType": 0, "WFKey": {"Value": {"string": "Authorization"}, "WFSerializationType": "WFTextTokenString"}, "WFValue": text_with("Bearer ", output(token, "Item da Lista"), "")}
                        ]
                    },
                    "WFSerializationType": "WFDictionaryFieldValue",
                },
            },
        ),
        action("getvalueforkey", {"UUID": link, "WFDictionaryKey": "url", "WFInput": attachment(output(response, "Conteúdo do URL"))}),
        action("conditional", {"GroupingIdentifier": branch, "WFControlFlowMode": 0, "WFCondition": 100, "WFInput": {"Type": "Variable", "Variable": attachment(output(link, "Valor do Dicionário"))}}),
        action("notification", {"WFNotificationActionTitle": SENT_TITLE, "WFNotificationActionBody": SENT_BODY, "WFNotificationActionSound": False}),
        action("conditional", {"GroupingIdentifier": branch, "WFControlFlowMode": 1}),
        action("getvalueforkey", {"UUID": message, "WFDictionaryKey": "message", "WFInput": attachment(output(response, "Conteúdo do URL"))}),
        action("conditional", {"GroupingIdentifier": expired_branch, "WFControlFlowMode": 0, "WFCondition": 99, "WFConditionalActionString": EXPIRED_CODE_MARK, "WFInput": {"Type": "Variable", "Variable": attachment(output(message, "Valor do Dicionário"))}}),
        action("gettext", {"UUID": reset_code, "WFTextActionText": CLEARED_CODE}),
        action("documentpicker.save", {"WFInput": attachment(output(reset_code, "Texto")), "WFAskWhereToSave": False, "WFFileDestinationPath": plain(CODE_FILE), "WFSaveFileOverwrite": True}),
        action("alert", {"WFAlertActionTitle": FAILURE_TITLE, "WFAlertActionMessage": EXPIRED_CODE_MESSAGE, "WFAlertActionCancelButtonShown": False}),
        action("conditional", {"GroupingIdentifier": expired_branch, "WFControlFlowMode": 1}),
        action("alert", {"WFAlertActionTitle": FAILURE_TITLE, "WFAlertActionMessage": text_with("", output(message, "Valor do Dicionário"), ""), "WFAlertActionCancelButtonShown": False}),
        action("conditional", {"GroupingIdentifier": expired_branch, "WFControlFlowMode": 2}),
        action("conditional", {"GroupingIdentifier": branch, "WFControlFlowMode": 2}),
    ]
    return {
        "WFWorkflowName": NAME,
        "WFWorkflowClientVersion": "2302.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 1440408063, "WFWorkflowIconGlyphNumber": 61440},
        "WFWorkflowTypes": ["ActionExtension"],
        "WFWorkflowHasShortcutInputVariables": True,
        "WFWorkflowInputContentItemClasses": ["WFAVAssetContentItem", "WFGenericFileContentItem"],
        "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowNoInputBehavior": {"Name": "WFWorkflowNoInputBehaviorAskForInput", "Parameters": {"ItemClass": "WFGenericFileContentItem"}},
        "WFWorkflowImportQuestions": [],
        "WFQuickActionSurfaces": [],
        "WFWorkflowActions": actions,
    }


def main():
    target = Path(sys.argv[1])
    unsigned = target.with_suffix(".unsigned.shortcut")
    unsigned.write_bytes(plistlib.dumps(build(), fmt=plistlib.FMT_BINARY))
    subprocess.run(["shortcuts", "sign", "--mode", "anyone", "--input", str(unsigned), "--output", str(target)], check=True)
    unsigned.unlink()
    target.chmod(0o644)


if __name__ == "__main__":
    main()
