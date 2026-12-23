// Горячие клавиши через Input Action System (InputContext → InputAction → InputBinding):
// рекомендованная Roblox замена UserInputService.InputBegan для игровых действий.
// Привязки создаются кодом, потому что место собирается Rojo из исходников.

const ReplicatedStorage = game.GetService("ReplicatedStorage");

export class KeyActions {
	private context: InputContext;

	constructor(name: string) {
		const folder = new Instance("Folder");
		folder.Name = "OsadaInputs";
		const context = new Instance("InputContext");
		context.Name = name;
		context.Parent = folder;
		// Создано на клиенте: папка видна только ему.
		folder.Parent = ReplicatedStorage;
		this.context = context;
	}

	/** Действие «нажатие клавиши»: обработчик зовётся один раз на нажатие. */
	bind(name: string, keyCode: Enum.KeyCode, handler: () => void): void {
		const action = new Instance("InputAction");
		action.Name = name;
		action.Type = Enum.InputActionType.Bool;
		const binding = new Instance("InputBinding");
		binding.Name = "Keyboard";
		binding.KeyCode = keyCode;
		binding.Parent = action;
		action.Pressed.Connect(handler);
		action.Parent = this.context;
	}

	setEnabled(enabled: boolean): void {
		if (this.context.Enabled !== enabled) this.context.Enabled = enabled;
	}
}
