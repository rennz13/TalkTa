/**
 * @format
 */

test('renders when the voice module is unavailable', () => {
  jest.isolateModules(() => {
    jest.doMock('@react-native-voice/voice', () => ({
      __esModule: true,
      default: null,
    }));

    const React = require('react');
    const ReactTestRenderer = require('react-test-renderer');
    const App = require('../App').default;

    ReactTestRenderer.act(() => {
      ReactTestRenderer.create(React.createElement(App));
    });
  });
});
